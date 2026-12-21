const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*", methods: ["GET", "POST"] } });

app.use(express.static(__dirname));

// --- НАСТРОЙКИ СЕРВЕРА: пароль и лимит игроков ---
// Задаются из Electron-клиента (global.__serverConfig) или переменными окружения
// (SERVER_PASSWORD / MAX_PLAYERS при запуске «node server.js» вручную).
function getServerConfig() {
    const c = (typeof global !== 'undefined' && global.__serverConfig) ? global.__serverConfig : {};
    let password = (typeof c.password === 'string' && c.password.trim() !== '') ? c.password.trim() : null;
    if (password === null && process.env.SERVER_PASSWORD && process.env.SERVER_PASSWORD.trim() !== '') password = process.env.SERVER_PASSWORD.trim();
    let maxPlayers = parseInt(c.maxPlayers, 10);
    if (!maxPlayers || maxPlayers < 1) maxPlayers = parseInt(process.env.MAX_PLAYERS, 10) || 8;
    return { password, maxPlayers };
}

// Статус сервера для хоста и мониторинга (без пароля, только статистика).
// Access-Control-Allow-Origin нужен для запросов со страницы file:// (десктопная
// Electron-сборка) и с чужих веб-страниц — иначе CORS блокирует fetch.
app.get('/status', (req, res) => {
    const cfg = getServerConfig();
    res.set('Access-Control-Allow-Origin', '*');
    res.json({ up: true, playersOnline: Object.keys(globalPlayers).length, maxPlayers: cfg.maxPlayers, hasPassword: cfg.password !== null });
});




const globalPlayers = {};
const globalWorldModifications = {};
const globalFloorItems = [];
const globalAnimals = [];
// Тайлы, для которых сервер уже сгенерировал напольный лут (защита от дублей)
const globalGeneratedTiles = new Set();

const globalSeed = Math.floor(Math.random() * 100000);

// --- ГЕНЕРАТОР МИРА (общий движок с клиентом: worldgen.js) ---
// Тот же сид = тот же мир в одиночке и мультиплеере. Биомы, реки, озёра,
// пляжи и геология руд считаются одинаково на сервере и на клиенте.
const WorldGen = require('./worldgen.js');
WorldGen.init(globalSeed);
// Детерминированный пер-тайловый рандом предметов (должен совпадать с клиентом)
function MathNoise2D(x, y) { let n = Math.sin(x * 12.9898 + y * 78.233 + globalSeed) * 43758.5453123; return n - Math.floor(n); }
const WATER_BIOMES = ['SEA', 'RIVER', 'LAKE', 'SHALLOW_SEA'];
function getBiomeAt(tileX, tileY) {
    return WorldGen.getBiomeNameAt(tileX, tileY);
}

function getDropsForFeature(feature, tx, ty) {
    const cx = tx * 64 + 32, cy = ty * 64 + 32;
    const drops = [];
    if (feature.type === 'tree') { drops.push({ name: 'log', count: Math.floor(Math.random() * 3) + 1 }); if (Math.random() < 0.25) drops.push({ name: 'stick', count: 1 }); }
    else if (feature.type === 'stone') { drops.push({ name: 'rock', count: 3 }); }
    else if (feature.type === 'coal_ore') { drops.push({ name: 'coal', count: 1 }); }
    else if (feature.type === 'copper_ore') { drops.push({ name: 'copper ore', count: 1 }); }
    else if (feature.type === 'tin_ore') { drops.push({ name: 'tin ore', count: 1 }); }
    else if (feature.type === 'iron_ore') { drops.push({ name: 'iron ore', count: 1 }); }
    else if (feature.type === 'sulfur_ore') { drops.push({ name: 'sulfur', count: 1 }); }
    else if (feature.type === 'placed_log') { drops.push({ name: 'log', count: 1 }); }
    else if (feature.type === 'door') { drops.push({ name: 'log', count: 2 }); }
    else if (feature.type === 'brick_wall') { drops.push({ name: 'brick wall', count: 1 }); }
    else if (feature.type === 'loom') { drops.push({ name: 'loom', count: 1 }); }
    else if (feature.type === 'bed') { drops.push({ name: 'bed', count: 1 }); }
    else if (feature.type === 'pot') { drops.push({ name: 'pot', count: 1 }); if (feature.crop) drops.push({ name: feature.crop, count: 1 }); }
    else if (feature.type === 'chest') { drops.push({ name: 'chest', count: 1 }); if (feature.itemSlots) { feature.itemSlots.forEach(s => { if (s) drops.push({ name: String(s.name || '').toLowerCase(), count: s.count }); }); } }
    else if (feature.type === 'bush') { drops.push({ name: 'stick', count: Math.floor(Math.random() * 3) + 1 }); if (Math.random() < 0.20) drops.push({ name: 'wildberries', count: 1 }); }
    else if (feature.type === 'corn_stalk') { drops.push({ name: 'corn', count: Math.floor(Math.random() * 3) + 1 }); }
    else if (feature.type === 'wheat_plant') { drops.push({ name: 'wheat', count: Math.floor(Math.random() * 3) + 1 }); }
    else if (feature.type === 'seaweed_plant') { drops.push({ name: 'seaweed', count: 1 }); }
    return drops.map(d => ({ ...d, x: cx + (Math.random() - 0.5) * 20, y: cy + (Math.random() - 0.5) * 20 }));
}

function getDropsForAnimal(type) {
    const drops = [];
    if (type === 'pig') { drops.push({ name: 'hide', count: 1 }); drops.push({ name: 'meat', count: Math.floor(Math.random() * 3) + 1 }); if (Math.random() < 0.5) drops.push({ name: 'fat', count: 1 }); }
    else if (type === 'sheep') { drops.push({ name: 'hide', count: 1 }); drops.push({ name: 'meat', count: Math.floor(Math.random() * 2) + 1 }); drops.push({ name: 'wool', count: 1 }); }
    else if (type === 'deer') { drops.push({ name: 'hide', count: Math.floor(Math.random() * 2) + 1 }); drops.push({ name: 'meat', count: Math.floor(Math.random() * 3) + 2 }); drops.push({ name: 'sinew', count: 1 }); }
    else if (type === 'wolf') { drops.push({ name: 'hide', count: 1 }); }
    else if (type === 'spider') { drops.push({ name: 'sinew', count: 1 }); }
    return drops;
}

// Разбор ключа тайла «dim_tx,ty» — безопасно возвращает { dim, tx, ty } или null
function parseTileKey(key) {
    if (typeof key !== 'string') return null;
    const parts = key.split('_');
    if (parts.length < 2) return null;
    const coords = parts[1].split(',').map(Number);
    if (!Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) return null;
    return { dim: parts[0], tx: coords[0], ty: coords[1]};
}

// Однократная генерация напольного лута для тайла (для всех клиентов сразу)
function ensureFloorItemsGenerated(key, tx, ty, dim) {
    if (globalGeneratedTiles.has(key)) return;
    globalGeneratedTiles.add(key);
    generateServerFloorItems(tx, ty, getBiomeAt(tx, ty), dim);
}

function spawnServerItem(wx, wy, name, count, dim = 'surface') {
    const item = { id: Math.random().toString(36).substr(2, 9), x: wx, y: wy, name, count, dim };
    globalFloorItems.push(item);
    io.emit('item_spawned', item);
}
function generateServerFloorItems(tx, ty, biome, dim) {
    let rand = MathNoise2D(tx, ty);
    const cx = tx * 64 + 32, cy = ty * 64 + 32;

    // Пещеры: на полу иногда лежат камни (новое)
    if (dim === 'cave') {
        if (rand >= 0.38 && rand < 0.3965) spawnServerItem(cx, cy, 'rock', 1, dim);
        return;
    }

    if (biome === 'FOREST' || biome === 'TAIGA' || biome === 'JUNGLE') {
        if (biome === 'JUNGLE') {
            if (rand >= 0.176 && rand < 0.191) spawnServerItem(cx, cy, 'stick', 1, dim);
            if (rand > 0.80 && rand < 0.82) spawnServerItem(cx + 8, cy + 8, 'wildberries', 1, dim);
        } else {
            if (rand >= 0.088 && rand < 0.103) spawnServerItem(cx, cy, 'stick', 1, dim);
            else if (rand >= 0.103 && rand < 0.113) spawnServerItem(cx, cy, 'apple', 1, dim);
            if (biome === 'TAIGA' && rand > 0.85 && rand < 0.865) spawnServerItem(cx + 8, cy + 8, 'wildberries', 1, dim);
            if (biome === 'FOREST' && rand > 0.90 && rand < 0.91) spawnServerItem(cx + 8, cy + 8, 'carrot', 1, dim);
        }
    }
    else if (biome === 'SWAMP') {
        if (rand > 0.55 && rand < 0.57) spawnServerItem(cx + 8, cy + 8, 'wildberries', 1, dim);
    }
    else if (biome === 'PLAIN' || biome === 'STEPPE' || biome === 'SAVANNA' || biome === 'DESERT') {
        if (rand >= 0.028 && rand < 0.0445 && biome !== 'DESERT') spawnServerItem(cx, cy, 'rock', 1, dim);
        if (rand > 0.93 && rand < 0.94) spawnServerItem(cx + 8, cy + 8, 'carrot', 1, dim);
    } 
    else if (biome === 'TUNDRA') {
        if (rand > 0.85 && rand < 0.865) spawnServerItem(cx + 8, cy + 8, 'wildberries', 1, dim);
    }
    // Картофель на всей суше, кроме тундры, пустыни и пляжей (паритет с одиночкой)
    if (biome !== 'TUNDRA' && biome !== 'DESERT' && biome !== 'BEACH_SAND' && biome !== 'BEACH_CLAY' && !WATER_BIOMES.includes(biome)) {
        if (rand > 0.9665 && rand < 0.9765) spawnServerItem(cx + 8, cy + 8, 'potato', 1, dim);
    }
}

function spawnServerAnimal(tx, ty, type, count, dim = 'surface') {
    for(let i=0; i<count; i++) {
        let maxH = 50; if (type === 'sheep') maxH = 40; if (type === 'deer') maxH = 100; if (type === 'wolf') maxH = 60; if (type === 'spider') maxH = 25;
        const animal = { 
            id: Math.random().toString(36).substr(2, 9), 
            x: tx * 64 + (Math.random() - 0.5) * 64 * 2, 
            y: ty * 64 + (Math.random() - 0.5) * 64 * 2, 
            type, health: maxH, maxHealth: maxH, state: 'wander', 
            targetX: 0, targetY: 0, wanderTime: 0, attackCooldown: 0, 
            fleeTime: 0, dim, angle: 0
        };
        globalAnimals.push(animal);
    }
}

io.on('connection', (socket) => {
    console.log(`[JOIN] ${socket.id}`);

    // Проверка пароля сервера (передаётся клиентом в handshake auth)
    const cfg = getServerConfig();
    if (cfg.password !== null) {
        const given = (socket.handshake.auth && typeof socket.handshake.auth.password === 'string') ? socket.handshake.auth.password : '';
        if (given !== cfg.password) {
            socket.emit('join_denied', { reason: 'wrong_password' });
            setTimeout(() => socket.disconnect(true), 200);
            return;
        }
    }
    // Проверка лимита игроков
    if (Object.keys(globalPlayers).length >= cfg.maxPlayers) {
        socket.emit('join_denied', { reason: 'server_full', maxPlayers: cfg.maxPlayers });
        setTimeout(() => socket.disconnect(true), 200);
        return;
    }

    globalPlayers[socket.id] = { id: socket.id, x: 0, y: 0, angle: 0, health: 100, hunger: 100, thirst: 100, score: 0, currentDimension: 'surface', onRaft: false, nickname: 'Survivor' };

    socket.emit('init_world', { players: globalPlayers, worldModifications: globalWorldModifications, seed: globalSeed, floorItems: globalFloorItems, animals: globalAnimals, playersOnline: Object.keys(globalPlayers).length, maxPlayers: cfg.maxPlayers });
    socket.broadcast.emit('player_joined', globalPlayers[socket.id]);

    socket.on('player_update', (data) => { if (globalPlayers[socket.id]) { Object.assign(globalPlayers[socket.id], data); socket.broadcast.emit('player_updated', globalPlayers[socket.id]); } });

    // Клиент сгенерировал новый тайл мира (исследование карты) в мультиплеере.
    // Сервер запоминает объект тайла (для будущих дропов при добыче) и
    // ОДИН раз генерирует напольный лут для этого тайла — так палки/камни/
    // яблоки/картофель появляются на полу и в мультиплеере, как в одиночке.
    socket.on('tile_generated', (data) => {
        if (!data || typeof data.key !== 'string') return;
        const key = data.key;
        const parsed = parseTileKey(key);
        if (!parsed) return;
        // Помним объект тайла (дерево/камень/куст/руда...), чтобы при разрушении
        // выдать дроп. null не храним — чтобы init_world не разбухал.
        if (!(key in globalWorldModifications)) {
            const f = data.feature;
            if (f && typeof f === 'object' && f.type) globalWorldModifications[key] = f;
        }
        ensureFloorItemsGenerated(key, parsed.tx, parsed.ty, parsed.dim);
    });

    socket.on('tile_modify', (data) => {
        const { key, value } = data;
        if (typeof key !== 'string') return;
        const parsed = parseTileKey(key);
        const oldFeature = globalWorldModifications[key];
        if (value === null) {
            if (oldFeature && oldFeature.type && parsed) {
                const dim = parsed.dim;
                const [tx, ty] = [parsed.tx, parsed.ty];
                if (data.noDrop) {
                    // Постройка разрушена ОРУЖИЕМ: дропа нет; уничтоженный сундук высыпает только содержимое
                    if (oldFeature.type === 'chest' && oldFeature.itemSlots) {
                        const cx = tx * 64 + 32, cy = ty * 64 + 32;
                        oldFeature.itemSlots.forEach(s => { if (s) spawnServerItem(cx + (Math.random() - 0.5) * 20, cy + (Math.random() - 0.5) * 20, String(s.name || '').toLowerCase(), s.count, dim); });
                    }
                } else {
                    const drops = getDropsForFeature(oldFeature, tx, ty);
                    // Дроп появляется в том же измерении, где был объект (пещера/поверхность)
                    drops.forEach(d => spawnServerItem(d.x, d.y, d.name, d.count, dim));
                }
            }
            globalWorldModifications[key] = null;
        } else {
            if (parsed) {
                const dim = parsed.dim;
                const [tx, ty] = [parsed.tx, parsed.ty];
                if (!(key in globalWorldModifications)) {
                    // Тайл ещё не был сгенерирован на сервере (страховка от гонки) —
                    // генерируем лут однократно
                    ensureFloorItemsGenerated(key, tx, ty, dim);
                }
                if (!globalWorldModifications[key] && value && value.type === 'dug') {
                    // Digging with a shovel: the server hands out the resource (1 unit) and remembers
                    // that the tile is already dug out — you can't dig it a second time
                    const biome = getBiomeAt(tx, ty);
                    let drop = null;
                    if (biome === 'BEACH_SAND') drop = 'sand';
                    else if (biome === 'BEACH_CLAY') drop = 'clay';
                    else if (!WATER_BIOMES.includes(biome) && biome !== 'DESERT') drop = 'mud';
                    if (drop) spawnServerItem(tx * 64 + 32, ty * 64 + 32, drop, 1, dim);
                }
            }
            globalWorldModifications[key] = value;
        }
        socket.broadcast.emit('tile_modified', data);
    });

    socket.on('pickup_item', (itemId) => {
        const itemIndex = globalFloorItems.findIndex(i => i.id === itemId);
        if (itemIndex !== -1) {
            const item = globalFloorItems[itemIndex];
            const player = globalPlayers[socket.id];
            if (player) {
                // Предмет можно подобрать только из своего измерения (пещера/поверхность)
                const dist = Math.hypot(player.x - item.x, player.y - item.y);
                if (dist < 200 && (player.currentDimension || 'surface') === (item.dim || 'surface')) {
                    globalFloorItems.splice(itemIndex, 1);
                    io.emit('item_picked_up', { id: itemId, playerId: socket.id, item: { name: item.name, count: item.count } });
                }
            }
        }
    });

    socket.on('damage_animal', (data) => {
        const animal = globalAnimals.find(a => a.id === data.id);
        if (animal) {
            animal.health -= data.damage;
            animal.fleeTime = 5; animal.state = 'flee';
            if (animal.health <= 0) {
                globalAnimals.splice(globalAnimals.indexOf(animal), 1);
                io.emit('animal_killed', { id: animal.id });
                const drops = getDropsForAnimal(animal.type);
                // Дроп падает в измерении животного (паук в пещере — синев в пещере)
                drops.forEach(d => spawnServerItem(animal.x, animal.y, d.name, d.count, animal.dim || 'surface'));
            }
        }
    });

    socket.on('damage_player', (data) => {
        if (globalPlayers[data.targetId]) {
            globalPlayers[data.targetId].health -= data.damage;
            io.emit('player_damaged', { id: data.targetId, health: globalPlayers[data.targetId].health });
        }
    });

    socket.on('give_item', (data) => {
        io.to(data.targetId).emit('receive_item', { fromId: socket.id, item: data.item });
    });

    socket.on('disconnect', () => { delete globalPlayers[socket.id]; io.emit('player_left', socket.id); });
});

let lastTime = Date.now();
setInterval(() => {
    let now = Date.now();
    let dt = (now - lastTime) / 1000;
    lastTime = now;

    if (Math.random() < 0.2 && globalAnimals.length < 25) {
        const playerIds = Object.keys(globalPlayers);
        if (playerIds.length > 0) {
            // Наземные животные спавнятся только рядом с игроками НА ПОВЕРХНОСТИ
            const surfacePlayers = Object.values(globalPlayers).filter(p => (p.currentDimension || 'surface') === 'surface');
            if (surfacePlayers.length > 0) {
                const p = surfacePlayers[Math.floor(Math.random() * surfacePlayers.length)];
                let spawnAngle = Math.random() * Math.PI * 2; let spawnDist = 800 + Math.random() * 400;
                let sx = p.x + Math.cos(spawnAngle) * spawnDist; let sy = p.y + Math.sin(spawnAngle) * spawnDist;
                let stx = Math.floor(sx / 64); let sty = Math.floor(sy / 64);
                let bio = getBiomeAt(stx, sty);
                if (!WATER_BIOMES.includes(bio)) {
                    let rand = Math.random(); let groupSize = Math.floor(Math.random() * 5) + 1;
                    if (bio === 'FOREST' || bio === 'TAIGA' || bio === 'JUNGLE') { if (rand < 0.225) spawnServerAnimal(stx, sty, 'wolf', Math.random() > 0.5 ? groupSize : 1, 'surface'); else if (rand >= 0.3 && rand < 0.6) spawnServerAnimal(stx, sty, 'deer', groupSize, 'surface'); else if (rand >= 0.6) spawnServerAnimal(stx, sty, 'pig', groupSize, 'surface'); }
                    else if (bio === 'PLAIN' || bio === 'SAVANNA') { if (rand < 0.15) spawnServerAnimal(stx, sty, 'wolf', groupSize, 'surface'); else if (rand >= 0.2 && rand < 0.5) spawnServerAnimal(stx, sty, 'sheep', groupSize, 'surface'); else if (rand >= 0.5) spawnServerAnimal(stx, sty, 'pig', groupSize, 'surface'); }
                    else if (bio === 'STEPPE' || bio === 'SWAMP') { if (rand < 0.15) spawnServerAnimal(stx, sty, 'wolf', groupSize, 'surface'); else if (rand >= 0.2 && rand < 0.6) spawnServerAnimal(stx, sty, 'sheep', groupSize, 'surface'); else if (rand >= 0.6) spawnServerAnimal(stx, sty, 'deer', groupSize, 'surface'); }
                }
            }
        }
    }

    // ПАУКИ В ПЕЩЕРАХ (паритет с одиночкой): спавнятся рядом с игроками,
    // находящимися в пещерном измерении. Лимит — 8 пауков на сервер.
    const cavePlayers = Object.values(globalPlayers).filter(p => p.currentDimension === 'cave');
    if (cavePlayers.length > 0) {
        const caveSpiders = globalAnimals.filter(a => (a.dim || 'surface') === 'cave').length;
        if (caveSpiders < 8 && Math.random() < 0.2) {
            const p = cavePlayers[Math.floor(Math.random() * cavePlayers.length)];
            let sa = Math.random() * Math.PI * 2; let sd = 400 + Math.random() * 300;
            let sx = p.x + Math.cos(sa) * sd; let sy = p.y + Math.sin(sa) * sd;
            spawnServerAnimal(Math.floor(sx / 64), Math.floor(sy / 64), 'spider', 1, 'cave');
        }
    }

    for (let i = globalAnimals.length - 1; i >= 0; i--) {
        let a = globalAnimals[i];
        let nearestPlayer = null; let minDist = Infinity;
        for (let id in globalPlayers) { let p = globalPlayers[id]; if (p.currentDimension !== a.dim) continue; let d = Math.hypot(p.x - a.x, p.y - a.y); if (d < minDist) { minDist = d; nearestPlayer = p; } }

        if (nearestPlayer) {
            let dx = nearestPlayer.x - a.x; let dy = nearestPlayer.y - a.y; let dist = Math.hypot(dx, dy);
            if (dist > 1500) { globalAnimals.splice(i, 1); continue; }
            if (dist < 0.1) dist = 0.1;
            a.attackCooldown = Math.max(0, a.attackCooldown - dt);
            a.fleeTime = Math.max(0, a.fleeTime - dt);
            if (a.type === 'wolf' || a.type === 'spider') { if (dist < 250) a.state = 'chase'; else if (dist > 400) a.state = 'wander'; } else { if (a.fleeTime > 0) a.state = 'flee'; else a.state = 'wander'; }
            
            // НОВОЕ: Обновление угла поворота животного
            if (a.state === 'chase') { 
                let cspeed = a.type === 'spider' ? 75 : 65;
                let nx = dx / dist, ny = dy / dist; a.x += nx * cspeed * dt; a.y += ny * cspeed * dt; 
                a.angle = Math.atan2(ny, nx); 
                if (dist < 45 && a.attackCooldown === 0) { a.attackCooldown = 1.5; io.emit('animal_attack', { animalId: a.id, playerId: nearestPlayer.id, animalType: a.type, damage: a.type === 'spider' ? 10 : 20 }); } 
            }
            else if (a.state === 'flee') { 
                let nx = -dx / dist, ny = -dy / dist; a.x += nx * 80 * dt; a.y += ny * 80 * dt; 
                a.angle = Math.atan2(ny, nx); 
            }
            else if (a.state === 'wander') { 
                a.wanderTime -= dt; 
                if (a.wanderTime <= 0) { a.wanderTime = 2 + Math.random() * 3; a.targetX = a.x + (Math.random() - 0.5) * 200; a.targetY = a.y + (Math.random() - 0.5) * 200; } 
                let wdx = a.targetX - a.x, wdy = a.targetY - a.y, wdist = Math.hypot(wdx, wdy); 
                if (wdist > 5) { 
                    let spd = a.type === 'deer' ? 40 : 25; 
                    let nx = wdx / wdist, ny = wdy / wdist; 
                    a.x += nx * spd * dt; a.y += ny * spd * dt; 
                    a.angle = Math.atan2(ny, nx); 
                } 
            }
        }
    }
    io.emit('animals_sync', globalAnimals);
}, 100);

const PORT = process.env.PORT || 3000;
// Привязка ко всем интерфейсам: работают одновременно LAN, VPN (Hamachi/Radmin) и прямой IP
server.listen(PORT, '0.0.0.0', () => console.log(`Сервер запущен на 0.0.0.0:${PORT} (пароль: ${getServerConfig().password !== null ? 'вкл' : 'выкл'}, лимит: ${getServerConfig().maxPlayers} игроков)`));
