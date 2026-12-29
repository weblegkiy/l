/* Лампа Л 1.0.3 — https://weblegkiy.github.io/l/a.js */
(function (L, $) {
    'use strict';
    if (!L || !window.Lampa.Listener || !$ || window.legkiyCinema) return;

    function clean(s) {
        return String(s || '').replace(/[<>&"{}\x00-\x1f]/g, ' ').trim().slice(0, 140);
    }
    function media(s) {
        return typeof s === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)+interkh\.com\/[^\s<>"']+$/i.test(s) ? s : '';
    }
    function field(text, key) {
        var line = text.match(new RegExp('^\\s*' + key + '\\s*:\\s*(.+?)\\s*,?\\s*$', 'm'));
        if (line) return JSON.parse(line[1]);
    }
    // Read only literal JSON fields. Never run the provider's page scripts.
    function catalogue(html) {
        var raw = html.split(/makePlayer\(\s*\{/).pop();
        if (raw === html) {
            if (/видео недоступно|видео не найдено/i.test(html)) return [];
            throw Error('format');
        }
        if (/^\s*blocked:\s*true/m.test(raw)) return [];
        var seasons = field(raw, 'seasons');
        if (!seasons) {
            if (!/^\s*source\s*:/m.test(raw)) throw Error('format');
            seasons = [{season:0, episodes:[{hls:field(raw,'hls'), dash:field(raw,'dash'),
                audio:field(raw,'audio'), cc:field(raw,'cc')}]}];
        }
        var result = [];
        seasons.forEach(function (s) {
            if (s.blocked || !Array.isArray(s.episodes)) return;
            var episodes = [];
            s.episodes.forEach(function (v) {
                if (v.blocked || (!media(v.hls) && !media(v.dash))) return;
                episodes.push({
                    season: Number(s.season) || 0, number: parseInt(v.episode,10) || 0,
                    hls:media(v.hls), dash:media(v.dash),
                    audio: v.audio && Array.isArray(v.audio.names) ? v.audio.names.map(clean) : [],
                    subs: (Array.isArray(v.cc) ? v.cc : []).filter(function (x) { return x && media(x.url); })
                        .map(function (x) { return {label:clean(x.name),url:x.url}; })
                });
            });
            episodes.sort(function (a,b) { return a.number-b.number; });
            if (episodes.length) result.push(episodes);
        });
        if (!result.length && /https:/.test(raw) && !/"blocked":true/.test(raw)) throw Error('unsupported');
        return result.sort(function (a,b) { return a[0].season-b[0].season; });
    }

    function request(url, done) {
        var net = new L.Reguest(), ended = false;
        var timer = setTimeout(function () { finish('error'); }, 8500);
        function finish(err, body) {
            if (ended) return;
            ended = true;
            clearTimeout(timer);
            net.clear();
            done(err, body);
        }
        try {
            net.native(url, function (body) {
                if (typeof body !== 'string' || !body.trim() || body.length > 6000000) finish('error');
                else finish(null, body);
            }, function (e) { finish(e && e.status === 404 ? 'empty' : 'error'); },
            false, {dataType:'text', timeout:8000});
        } catch (e) { finish('error'); }
    }

    function lookup(movie, done) {
        var imdb = movie.imdb_id || (movie.external_ids || {}).imdb_id;
        var kp = movie.kinopoisk_id || movie.kp_id || movie.kinopoiskId;
        var ids = [];
        if (/^tt\d{5,12}$/.test(imdb)) ids.push('imdb/' + imdb);
        if (/^[1-9]\d{0,10}$/.test(kp)) ids.push('kp/' + kp);
        function find() {
            if (!ids.length) return done('id');
            var paths = ids.map(function (id) { return 'https://api.kinogram.best/embed/' + id; });
            paths.push('https://api.nextembed.ws/embed/' + ids[0]);
            var empty = false;
            function next() {
                if (!paths.length) return done(empty ? 'empty' : 'error');
                request(paths.shift(), function (err, body) {
                    var items;
                    if (!err) {
                        try { items = catalogue(body); } catch (e) { err = 'error'; }
                        if (items && items.length) return done(null, items);
                    }
                    if (!err || err === 'empty') empty = true;
                    next();
                });
            }
            next();
        }
        if (ids.length || !movie.id || movie.source !== 'tmdb' || !L.Api || !L.Api.sources || !L.Api.sources.tmdb || !L.Api.sources.tmdb.external_ids) return find();
        var finished = false;
        function resolved(data) {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (data && /^tt\d{5,12}$/.test(data.imdb_id)) ids.push('imdb/' + data.imdb_id);
            find();
        }
        var timer = setTimeout(resolved, 5000);
        L.Api.sources.tmdb.external_ids({id:movie.id,type:movie.name ? 'tv' : 'movie'},resolved,function () { resolved(); });
    }

    function probe(v, done) {
        var modes = ['hls','dash'].filter(function (k) { return v[k]; });
        var remaining = modes.length, results = [];
        modes.forEach(function (k) {
            request(v[k], function (err, text) {
                var hls = k === 'hls';
                if (!err && (hls ? /^\s*#EXTM3U/.test(text) && /#EXT-X-STREAM-INF|#EXTINF/.test(text) :
                        /<MPD[ >]/.test(text) && /<Representation/.test(text))) {
                    var re = hls ? /RESOLUTION=\d+x(\d+)/gi : /\bheight="(\d+)"/gi;
                    var m, max = 0;
                    while ((m = re.exec(text))) max = Math.max(max, +m[1]);
                    results.push({key:k, max:max, label:(max ? 'до ' + max + 'p · ' : '') + k.toUpperCase()});
                }
                if (!--remaining) done(results.sort(function (a,b) { return b.max-a.max; }));
            });
        });
    }

    function attach(e) {
        if (e.type !== 'complite' || !e.data || !e.data.movie) return;
        var movie = e.data.movie, name = clean(movie.title || movie.name || movie.original_title);
        var root = $(e.body || e.object.activity.render());
        var row = root.find('.full-start-new__buttons, .full-start__buttons').first();
        if (!row.length) row = root.find('.view--torrent').first().parent();
        if (!row.length || row.find('.legkiy-cinema').length) return;
        var button = $('<div class="full-start__button selector legkiy-cinema"><svg><use xlink:href="#sprite-play"></use></svg><span></span></div>');
        row.prepend(button);
        var title = button.find('span'), busy, seasons, checked, choices, pending, last, started;
        function label(s) { title.text(s); }
        function restore() { L.Controller.toggle('full_start'); }
        function menu(caption, items, back) {
            L.Select.show({title:caption,items:items,onBack:back || restore,
                onSelect:function (item) { item.action(); }});
        }
        function display() {
            label(seasons.length === 1 && !seasons[0][0].number ? 'легкофильм' : 'Серии');
        }
        function fail(reason) {
            busy = pending = false;
            seasons = null;
            label(reason === 'id' ? 'Нет ID' : reason === 'empty' ? 'Не найдено' : 'Повторить');
        }
        function search() {
            busy = true;
            started = Date.now();
            seasons = checked = null;
            label('Ищу…');
            lookup(movie, function (err, data) {
                if (err) return fail(err);
                seasons = data;
                var first = data[0][0];
                if (first.number) return ready();
                probe(first, function (list) {
                    if (!list.length) return fail('error');
                    checked = first;
                    choices = list;
                    ready();
                });
            });
        }
        function active() {
            return button.hasClass('focus') && document.documentElement.contains(button[0]);
        }
        function ready() {
            busy = false;
            display();
            if (pending && active()) open();
            pending = false;
        }
        function open() {
            if (seasons.length === 1) return episodes(seasons[0]);
            menu(name,seasons.map(function (group) {
                return {title:'Сезон ' + group[0].season, subtitle:'Серий — ' + group.length,
                    action:function () { episodes(group); }};
            }));
        }
        function episodes(group) {
            if (!group[0].number) return formats(group,group[0]);
            menu(name + ' · Сезон ' + group[0].season,group.map(function (v) {
                return {title:'Серия ' + v.number, subtitle:v.audio.slice(0,3).join(' · '),
                    action:function () { restore(); formats(group,v); }};
            }),seasons.length > 1 ? open : restore);
        }
        function formats(group,v) {
            if (v !== checked) {
                busy = true;
                label('Проверяю…');
                probe(v,function (list) {
                    busy = false;
                    display();
                    if (!list.length) return L.Noty.show('Серия недоступна. Выберите другую или обновите поиск.');
                    checked = v;
                    choices = list;
                    if (document.documentElement.contains(button[0]) && row.is(':visible') &&
                        L.Controller.enabled().name === 'full_start') formats(group,v);
                });
                return;
            }
            var options = choices.map(function (q) {
                return {title:'Смотреть · ' + q.label,subtitle:v.audio.filter(function (a) {
                    return a && a !== 'delete';
                }).join(' · ') || 'Звуковая дорожка в плеере', action:function () {
                    restore();
                    play(group,v,q.key);
                }};
            });
            options.push({title:'Обновить поиск',action:function () { restore(); search(); }});
            menu(name + (v.number ? ' · ' + v.season + ' сезон, ' + v.number + ' серия' : ''),
                options,v.number ? function () { episodes(group); } : restore);
        }
        function play(group,v,key) {
            function build(x) {
                var hash = L.Utils.hash(['legkiy',movie.imdb_id || movie.id || name,x.season,x.number].join('/'));
                return {title:name + (x.number ? ' · S' + x.season + ' E' + x.number : ''),
                    launch_player:'lampa',url:x[key] || x.hls || x.dash,card:movie,subtitles:x.subs,
                    translate:{tracks:x.audio.map(function (a) { return {language:a}; })},
                    timeline:L.Timeline.view(hash)};
            }
            var list = group.map(build), entry = build(v);
            if (list.length > 1) entry.playlist = list;
            if (movie.id) L.Favorite.add('history',movie,100);
            if (L.Player.runas) L.Player.runas('lampa');
            L.Player.play(entry);
            L.Player.playlist(list);
        }
        button.on('hover:enter',function () {
            if (busy) { pending = true; return L.Noty.show('Проверяю доступность…'); }
            if (!seasons || Date.now()-started > 600000) { pending = true; return search(); }
            open();
        });
        button.on('hover:long',function () { if (!busy) search(); });
        button.on('hover:focus',function () {
            last = L.Controller.enabled();
            if (last && last.name === 'full_start' && last.controller && last.controller.link) last.controller.link.last = button[0];
        });
        button.on('hover:blur',function () { pending = false; });
        search();
    }
    L.Listener.follow('full',attach);
    window.legkiyCinema = '1.0.3';
})(window.Lampa,window.jQuery || window.$);
