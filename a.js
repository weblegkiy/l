/* Лампа Л 1.1.0 — https://weblegkiy.github.io/l/a.js */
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

    // Match the exact title, release year and format. No guessed episodes.
    function libria(movie, done) {
        var title = clean(movie.title || movie.name);
        var year = parseInt(movie.release_date || movie.first_air_date || movie.year,10);
        var tv = !!(movie.first_air_date || movie.number_of_seasons || movie.media_type === 'tv');
        var root = 'https://api.anilibria.app/api/v1/';
        function norm(s) { return clean(s).toLowerCase().replace(/ё/g,'е').replace(/[^a-zа-я0-9]/g,''); }
        function get(path, next) {
            request(root+path,function (err, body) {
                if (err) return done(err);
                var data;
                try { data = JSON.parse(body); } catch (e) { return done('error'); }
                next(data);
            });
        }
        if (!title || !year || !norm(title)) return done('empty');
        get('app/search/releases?query='+encodeURIComponent(title),function (rows) {
            if (!Array.isArray(rows)) return done('error');
            var hits = rows.filter(function (r) {
                return r && r.name && r.type && Number(r.year) === year && /^\d+$/.test(r.id) &&
                    (r.type.value === 'MOVIE') !== tv &&
                    [r.name.main,r.name.english].some(function (s) { return norm(s) === norm(title); });
            });
            if (hits.length !== 1) return done('empty');
            get('anime/releases/'+hits[0].id,function (release) {
                if (!release || !Array.isArray(release.episodes)) return done('error');
                var group = [];
                release.episodes.forEach(function (ep) {
                    if (!ep || (tv && !(+ep.ordinal > 0))) return;
                    var v = {season:tv ? 1 : 0,number:tv ? +ep.ordinal : 0,audio:['AniLibria'],subs:[]};
                    [1080,720,480].forEach(function (q) {
                        var url = ep['hls_'+q];
                        if (typeof url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)+libria\.fun\/[^\s<>"']+$/i.test(url))
                            v['lib'+q] = url;
                    });
                    if (v.lib1080 || v.lib720 || v.lib480) group.push(v);
                });
                group.sort(function (a,b) { return a.number-b.number; });
                if (!group.length || (!tv && group.length !== 1)) return done('empty');
                done(null,[group]);
            });
        });
    }

    function findAll(movie, done) {
        var anime = movie.original_language === 'ja' || (movie.genres || []).some(function (g) {
            return g && (g.id === 16 || /аниме/i.test(g.name));
        });
        if (!anime) return lookup(movie,done);
        var remaining = 2, primary, other, reason;
        function complete() {
            if (--remaining) return;
            if (!primary) return other ? done(null,other) : done(reason);
            if (other) primary.forEach(function (group) {
                if (group[0].season !== other[0][0].season) return;
                group.forEach(function (v) {
                    var alt = other[0].filter(function (x) { return v.number === x.number; })[0];
                    if (alt) v.alt = alt;
                });
            });
            done(null,primary);
        }
        lookup(movie,function (err,data) { reason=err; primary=data; complete(); });
        libria(movie,function (err,data) { other=data; complete(); });
    }

    function sources() {
        return ((L.Manifest || {}).plugins || []).filter(function (p) {
            return p && p.type === 'video' && typeof p.onContextLauch === 'function' &&
                !/torrent|torrserver|rutube|рутуб/i.test([p.component,p.name].join(' '));
        });
    }

    // Only on explicit selection. Pin the external module and fail closed on changes.
    var loading = false;
    function optionalModule(callback) {
        if (loading) return;
        var script = document.createElement('script');
        if (!('integrity' in script)) return L.Noty.show('Устройство не поддерживает проверку модуля');
        loading = true;
        var finished = false, timer = setTimeout(finish,12000);
        function finish() {
            if (finished) return;
            finished = true;
            loading = false;
            clearTimeout(timer);
            if (script.parentNode) script.parentNode.removeChild(script);
            var p = sources().filter(function (x) { return x.component === 'online_mod'; })[0];
            if (p) callback(p);
            else L.Noty.show('Онлайн Мод не загрузился. Основной поиск доступен.');
        }
        script.crossOrigin = 'anonymous';
        script.integrity = 'sha384-x3ttcVhBIN4mUyDSJ8AZwf92kwaqU/rxdov2WQSOTm5RQAL53mY5IHv3iC5RXF+8';
        script.src = 'https://nb557.github.io/plugins/online_mod.js';
        script.onload = script.onerror = finish;
        document.head.appendChild(script);
    }

    function probe(v, done) {
        if (v.alt) {
            var pending = 2, modesFound = [];
            function collect(options) {
                modesFound = modesFound.concat(options);
                if (!--pending) done(modesFound.sort(function(a,b) { return b.max-a.max; }));
            }
            inspect(v,collect);
            inspect(v.alt,collect);
        } else inspect(v,done);
    }
    function inspect(v,done) {
        var modes = ['hls','dash','lib1080','lib720','lib480'].filter(function (k) { return v[k]; });
        var remaining = modes.length, results = [];
        if (!remaining) return done([]);
        modes.forEach(function (k) {
            request(v[k], function (err, text) {
                var lib = k.indexOf('lib') === 0, hls = k !== 'dash';
                if (!err && (hls ? /^\s*#EXTM3U/.test(text) && /#EXT-X-STREAM-INF|#EXTINF/.test(text) :
                        /<MPD[ >]/.test(text) && /<Representation/.test(text))) {
                    var re = hls ? /RESOLUTION=\d+x(\d+)/gi : /\bheight="(\d+)"/gi;
                    var m, max = 0;
                    while ((m = re.exec(text))) max = Math.max(max, +m[1]);
                    if (lib) max = Number(k.slice(3));
                    var provider = lib ? 'AniLibria' : 'Collaps';
                    results.push({key:k, max:max, audio:v.audio || [],
                        label:(max ? (lib ? '' : 'до ') + max + 'p · ' : '') + provider + ' · ' + (hls ? 'HLS' : 'DASH')});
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
        function extraOptions() {
            var items = [], hasMod = false;
            function launch(p) {
                if (!document.documentElement.contains(button[0]) || !row.is(':visible')) return;
                try { p.onContextLauch(movie); } catch (e) { L.Noty.show('Источник не открылся'); }
            }
            sources().forEach(function (p) {
                if (p.component === 'online_mod') hasMod = true;
                items.push({title:'Искать · ' + clean(p.name || p.component),subtitle:'Открыть подключённый источник',
                    action:function () { restore(); launch(p); }});
            });
            if (!hasMod) items.push({title:'Другие источники',subtitle:'Поиск через Онлайн Мод',
                action:function () {
                    menu('Сторонний плагин Онлайн Мод',[
                        {title:'Загрузить и открыть',subtitle:'Код nb557.github.io получит доступ к данным Lampa и откроет поиск фильма',
                            action:function () { restore(); optionalModule(function (p) {
                                if (L.Controller.enabled().name === 'full_start') launch(p);
                            }); }},
                        {title:'Отмена',action:restore}
                    ]);
                }});
            items.push({title:'Обновить поиск',action:function () { restore(); search(); }});
            return items;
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
            findAll(movie, function (err, data) {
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
                    if (!list.length) {
                        if (active()) menu('Нет потока для этой серии',extraOptions());
                        return;
                    }
                    checked = v;
                    choices = list;
                    if (document.documentElement.contains(button[0]) && row.is(':visible') &&
                        L.Controller.enabled().name === 'full_start') formats(group,v);
                });
                return;
            }
            var options = choices.map(function (q) {
                return {title:'Смотреть · ' + q.label,subtitle:q.audio.filter(function (a) {
                    return a && a !== 'delete';
                }).join(' · ') || 'Звуковая дорожка в плеере', action:function () {
                    restore();
                    play(group,v,q.key);
                }};
            });
            options = options.concat(extraOptions());
            menu(name + (v.number ? ' · ' + v.season + ' сезон, ' + v.number + ' серия' : ''),
                options,v.number ? function () { episodes(group); } : restore);
        }
        function play(group,v,key) {
            var lib = key.indexOf('lib') === 0;
            function build(x) {
                if (lib && x.alt) x=x.alt;
                var hash = L.Utils.hash(['legkiy',movie.imdb_id || movie.id || name,x.season,x.number].join('/'));
                return {title:name + (x.number ? ' · S' + x.season + ' E' + x.number : ''),
                    launch_player:'lampa',url:x[key] || x.hls || x.dash || x.lib1080 || x.lib720 || x.lib480,card:movie,subtitles:x.subs,
                    translate:{tracks:x.audio.map(function (a) { return {language:a}; })},
                    timeline:L.Timeline.view(hash)};
            }
            var list = group.filter(function (x) { return !lib || x.alt || x.lib1080 || x.lib720 || x.lib480; }).map(build), entry = build(v);
            if (list.length > 1) entry.playlist = list;
            if (movie.id) L.Favorite.add('history',movie,100);
            if (L.Player.runas) L.Player.runas('lampa');
            L.Player.play(entry);
            L.Player.playlist(list);
        }
        button.on('hover:enter',function () {
            if (busy) { pending = true; return L.Noty.show('Проверяю доступность…'); }
            if (!seasons) return menu(name + ' · ' + title.text(),extraOptions());
            if (Date.now()-started > 600000) { pending = true; return search(); }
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
    window.legkiyCinema = '1.1.0';
})(window.Lampa,window.jQuery || window.$);
