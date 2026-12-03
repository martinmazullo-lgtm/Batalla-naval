const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const BOARD_SIZE = 10;

// Flota oficial de Batalla Naval (Hasbro / Milton Bradley)
const FLEET_CONFIG = [
    { id: 'carrier', name: 'Portaaviones', size: 5 },
    { id: 'battleship', name: 'Acorazado', size: 4 },
    { id: 'cruiser', name: 'Crucero', size: 3 },
    { id: 'submarine', name: 'Submarino', size: 3 },
    { id: 'destroyer', name: 'Destructor', size: 2 }
];

const rooms = {};

// =========================================================================
// VALIDACIÓN DE FLOTA Y POSICIONAMIENTO AUTOMÁTICO
// =========================================================================

function validateFleetPlacement(ships) {
    if (!Array.isArray(ships) || ships.length !== FLEET_CONFIG.length) {
        return { valid: false, reason: 'La flota debe tener exactamente 5 barcos.' };
    }

    const occupied = new Set();
    const expectedSizes = FLEET_CONFIG.map(s => s.size).sort((a, b) => b - a);
    const providedSizes = ships.map(s => Number(s.size)).sort((a, b) => b - a);

    for (let i = 0; i < expectedSizes.length; i++) {
        if (expectedSizes[i] !== providedSizes[i]) {
            return { valid: false, reason: 'Los tamaños de los barcos no coinciden con la flota oficial (5, 4, 3, 3, 2).' };
        }
    }

    const normalizedShips = [];

    for (const ship of ships) {
        const row = Number(ship.row);
        const col = Number(ship.col);
        const size = Number(ship.size);
        const orientation = ship.orientation === 'V' ? 'V' : 'H';

        if (row < 0 || col < 0 || row >= BOARD_SIZE || col >= BOARD_SIZE) {
            return { valid: false, reason: 'Un barco está fuera del tablero.' };
        }

        const cells = [];
        for (let i = 0; i < size; i++) {
            const r = orientation === 'V' ? row + i : row;
            const c = orientation === 'H' ? col + i : col;

            if (r >= BOARD_SIZE || c >= BOARD_SIZE) {
                return { valid: false, reason: `El barco ${ship.name || ''} sobresale del tablero.` };
            }

            const key = `${r},${c}`;
            if (occupied.has(key)) {
                return { valid: false, reason: 'Los barcos no pueden superponerse entre sí.' };
            }
            occupied.add(key);
            cells.push({ r, c, hit: false });
        }

        normalizedShips.push({
            id: ship.id,
            name: ship.name,
            size,
            row,
            col,
            orientation,
            cells,
            sunk: false
        });
    }

    return { valid: true, ships: normalizedShips };
}

function generateRandomFleet() {
    while (true) {
        const occupied = new Set();
        const ships = [];
        let success = true;

        for (const template of FLEET_CONFIG) {
            let placed = false;
            for (let attempt = 0; attempt < 150; attempt++) {
                const orientation = Math.random() < 0.5 ? 'H' : 'V';
                const maxR = orientation === 'V' ? BOARD_SIZE - template.size : BOARD_SIZE - 1;
                const maxC = orientation === 'H' ? BOARD_SIZE - template.size : BOARD_SIZE - 1;
                const row = Math.floor(Math.random() * (maxR + 1));
                const col = Math.floor(Math.random() * (maxC + 1));

                const cells = [];
                let overlap = false;
                for (let i = 0; i < template.size; i++) {
                    const r = orientation === 'V' ? row + i : row;
                    const c = orientation === 'H' ? col + i : col;
                    const key = `${r},${c}`;
                    if (occupied.has(key)) {
                        overlap = true;
                        break;
                    }
                    cells.push({ r, c, hit: false });
                }

                if (!overlap) {
                    cells.forEach(cell => occupied.add(`${cell.r},${cell.c}`));
                    ships.push({
                        id: template.id,
                        name: template.name,
                        size: template.size,
                        row,
                        col,
                        orientation,
                        cells,
                        sunk: false
                    });
                    placed = true;
                    break;
                }
            }
            if (!placed) {
                success = false;
                break;
            }
        }

        if (success) return ships;
    }
}

// =========================================================================
// INTELIGENCIA ARTIFICIAL DE BOTS (FÁCIL, MEDIO, DIFÍCIL)
// =========================================================================

function chooseBotShot(bot, targetPlayer) {
    const diff = bot.difficulty || 'medium';
    const shotSet = new Set(bot.shotsFired.map(s => `${s.r},${s.c}`));
    const available = [];

    for (let r = 0; r < BOARD_SIZE; r++) {
        for (let c = 0; c < BOARD_SIZE; c++) {
            if (!shotSet.has(`${r},${c}`)) {
                available.push({ r, c });
            }
        }
    }

    if (available.length === 0) return { r: 0, c: 0 };

    // FÁCIL: Disparos completamente aleatorios
    if (diff === 'easy') {
        return available[Math.floor(Math.random() * available.length)];
    }

    // Impactos activos sobre barcos que aún NO están hundidos
    const unsunkHits = [];
    targetPlayer.ships.forEach(ship => {
        if (!ship.sunk) {
            ship.cells.forEach(cell => {
                if (cell.hit) unsunkHits.push({ r: cell.r, c: cell.c });
            });
        }
    });

    // MODO CACERÍA (TARGET MODE) para Medio y Difícil cuando hay barco herido
    if (unsunkHits.length > 0) {
        // Si hay 2 o más impactos alineados, priorizar los extremos de esa línea
        if (unsunkHits.length >= 2) {
            const alignedTargets = [];
            for (let i = 0; i < unsunkHits.length; i++) {
                for (let j = i + 1; j < unsunkHits.length; j++) {
                    const a = unsunkHits[i];
                    const b = unsunkHits[j];
                    if (a.r === b.r && Math.abs(a.c - b.c) === 1) {
                        const minC = Math.min(a.c, b.c) - 1;
                        const maxC = Math.max(a.c, b.c) + 1;
                        if (minC >= 0 && !shotSet.has(`${a.r},${minC}`)) alignedTargets.push({ r: a.r, c: minC });
                        if (maxC < BOARD_SIZE && !shotSet.has(`${a.r},${maxC}`)) alignedTargets.push({ r: a.r, c: maxC });
                    }
                    if (a.c === b.c && Math.abs(a.r - b.r) === 1) {
                        const minR = Math.min(a.r, b.r) - 1;
                        const maxR = Math.max(a.r, b.r) + 1;
                        if (minR >= 0 && !shotSet.has(`${minR},${a.c}`)) alignedTargets.push({ r: minR, c: a.c });
                        if (maxR < BOARD_SIZE && !shotSet.has(`${maxR},${a.c}`)) alignedTargets.push({ r: maxR, c: a.c });
                    }
                }
            }
            if (alignedTargets.length > 0) {
                return alignedTargets[Math.floor(Math.random() * alignedTargets.length)];
            }
        }

        // Si hay 1 impacto (o impactos sin dirección aún), disparar a celdas ortogonales adyacentes
        const adjTargets = [];
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        unsunkHits.forEach(h => {
            dirs.forEach(([dr, dc]) => {
                const nr = h.r + dr;
                const nc = h.c + dc;
                if (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE && !shotSet.has(`${nr},${nc}`)) {
                    adjTargets.push({ r: nr, c: nc });
                }
            });
        });

        if (adjTargets.length > 0) {
            return adjTargets[Math.floor(Math.random() * adjTargets.length)];
        }
    }

    // MODO BÚSQUEDA (HUNT MODE)
    if (diff === 'medium') {
        return available[Math.floor(Math.random() * available.length)];
    }

    // DIFÍCIL: Mapa de calor probabilístico según los barcos enemigos que siguen a flote
    const remainingSizes = targetPlayer.ships.filter(s => !s.sunk).map(s => s.size);
    const heat = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(0));

    for (const size of remainingSizes) {
        // Horizontal
        for (let r = 0; r < BOARD_SIZE; r++) {
            for (let c = 0; c <= BOARD_SIZE - size; c++) {
                let possible = true;
                for (let k = 0; k < size; k++) {
                    if (shotSet.has(`${r},${c + k}`)) {
                        possible = false;
                        break;
                    }
                }
                if (possible) {
                    for (let k = 0; k < size; k++) heat[r][c + k] += 1;
                }
            }
        }
        // Vertical
        for (let r = 0; r <= BOARD_SIZE - size; r++) {
            for (let c = 0; c < BOARD_SIZE; c++) {
                let possible = true;
                for (let k = 0; k < size; k++) {
                    if (shotSet.has(`${r + k},${c}`)) {
                        possible = false;
                        break;
                    }
                }
                if (possible) {
                    for (let k = 0; k < size; k++) heat[r + k][c] += 1;
                }
            }
        }
    }

    let maxHeat = -1;
    let bestCells = [];
    for (const cell of available) {
        // Bonus de paridad tablero de ajedrez
        const score = heat[cell.r][cell.c] * 10 + ((cell.r + cell.c) % 2 === 0 ? 2 : 0);
        if (score > maxHeat) {
            maxHeat = score;
            bestCells = [cell];
        } else if (score === maxHeat) {
            bestCells.push(cell);
        }
    }

    return bestCells[Math.floor(Math.random() * bestCells.length)];
}

// =========================================================================
// GESTIÓN DE SALAS Y ESTADO DE PARTIDA
// =========================================================================

function createRoom(roomId) {
    return {
        id: roomId,
        phase: 'lobby', // 'lobby' | 'setup' | 'battle' | 'ended'
        players: [],
        turnIndex: 0,
        winnerId: null,
        lastEvent: null,
        statusText: 'Esperando comandante rival...'
    };
}

function getDiffLabel(diff) {
    if (diff === 'easy') return 'Fácil';
    if (diff === 'hard') return 'Difícil';
    return 'Medio';
}

function broadcastRoom(room) {
    room.players.forEach(viewer => {
        if (viewer.isBot) return;

        const opponent = room.players.find(p => p.id !== viewer.id) || null;

        const payload = {
            roomId: room.id,
            phase: room.phase,
            myId: viewer.id,
            turnPlayerId: room.players[room.turnIndex]?.id || null,
            winnerId: room.winnerId,
            lastEvent: room.lastEvent,
            statusText: room.statusText,
            me: {
                id: viewer.id,
                name: viewer.name,
                ready: viewer.ready,
                ships: viewer.ships,
                incomingShots: opponent ? opponent.shotsFired : []
            },
            opponent: opponent ? {
                id: opponent.id,
                name: opponent.name,
                isBot: opponent.isBot,
                difficulty: opponent.difficulty || null,
                ready: opponent.ready,
                // Solo revelar barcos enemigos si están HUNDIDOS o si la partida terminó
                revealedShips: opponent.ships.filter(s => s.sunk || room.phase === 'ended'),
                sunkCount: opponent.ships.filter(s => s.sunk).length,
                totalShips: opponent.ships.length,
                myShots: viewer.shotsFired
            } : null
        };

        io.to(viewer.id).emit('gameState', payload);
    });
}

function processShot(room, shooter, target, r, c) {
    if (shooter.shotsFired.some(s => s.r === r && s.c === c)) {
        return { valid: false, reason: 'Ya disparaste en esa coordenada.' };
    }

    let hitShip = null;
    for (const ship of target.ships) {
        const cell = ship.cells.find(cell => cell.r === r && cell.c === c);
        if (cell) {
            cell.hit = true;
            hitShip = ship;
            break;
        }
    }

    let resultType = 'miss';
    let sunkShipName = null;

    if (hitShip) {
        const allHit = hitShip.cells.every(cell => cell.hit);
        if (allHit) {
            hitShip.sunk = true;
            resultType = 'sunk';
            sunkShipName = hitShip.name;
        } else {
            resultType = 'hit';
        }
    }

    const shotRecord = {
        r,
        c,
        result: resultType,
        shipId: hitShip ? hitShip.id : null,
        shipName: sunkShipName
    };
    shooter.shotsFired.push(shotRecord);

    const coordLabel = `${String.fromCharCode(65 + r)}${c + 1}`;
    room.lastEvent = {
        id: Date.now() + Math.random(),
        shooterId: shooter.id,
        targetId: target.id,
        r,
        c,
        result: resultType,
        shipName: sunkShipName,
        coordLabel
    };

    const allEnemySunk = target.ships.every(s => s.sunk);
    if (allEnemySunk) {
        room.phase = 'ended';
        room.winnerId = shooter.id;
        room.statusText = `🏆 ¡${shooter.name} HUNDIO TODA LA FLOTA ENEMIGA Y GANÓ LA BATALLA!`;
        broadcastRoom(room);
        return { valid: true };
    }

    if (resultType === 'sunk') {
        room.statusText = `💥 ¡IMPACTO Y HUNDIDO! ${shooter.name} destruyó el ${sunkShipName} en ${coordLabel}.`;
    } else if (resultType === 'hit') {
        room.statusText = `🔥 ¡IMPACTO! ${shooter.name} acertó en ${coordLabel}.`;
    } else {
        room.statusText = `🌊 ¡AGUA! ${shooter.name} disparó a ${coordLabel}.`;
    }

    // Cambiar de turno
    room.turnIndex = (room.turnIndex + 1) % room.players.length;
    broadcastRoom(room);
    triggerBotTurnIfNeeded(room);
    return { valid: true };
}

function triggerBotTurnIfNeeded(room) {
    if (room.phase !== 'battle') return;
    const current = room.players[room.turnIndex];
    if (!current || !current.isBot) return;

    const target = room.players.find(p => p.id !== current.id);
    if (!target) return;

    setTimeout(() => {
        if (room.phase !== 'battle') return;
        if (room.players[room.turnIndex]?.id !== current.id) return;

        const { r, c } = chooseBotShot(current, target);
        processShot(room, current, target, r, c);
    }, 1150);
}

// =========================================================================
// EVENTOS SOCKET.IO
// =========================================================================

io.on('connection', (socket) => {
    socket.on('joinRoom', ({ roomId, playerName, vsBot, botDifficulty }) => {
        const cleanRoomId = (roomId || 'OCEANO-1').trim().toUpperCase();
        const cleanName = (playerName || 'Comandante').trim().slice(0, 16);

        if (!rooms[cleanRoomId]) {
            rooms[cleanRoomId] = createRoom(cleanRoomId);
        }
        const room = rooms[cleanRoomId];

        if (room.players.length >= 2) {
            socket.emit('errorMsg', 'La sala ya está completa (máximo 2 comandantes).');
            return;
        }

        room.players.push({
            id: socket.id,
            name: cleanName,
            isBot: false,
            ready: false,
            ships: [],
            shotsFired: []
        });

        socket.join(cleanRoomId);
        socket.roomId = cleanRoomId;
        socket.to(cleanRoomId).emit('user-joined-voice', socket.id);

        if (vsBot && room.players.length === 1) {
            const diff = ['easy', 'medium', 'hard'].includes(botDifficulty) ? botDifficulty : 'medium';
            const botNames = {
                easy: 'Cadete IA',
                medium: 'Capitán IA',
                hard: 'Almirante IA'
            };
            room.players.push({
                id: 'bot_' + Math.random().toString(36).slice(2, 8),
                name: `${botNames[diff]} [${getDiffLabel(diff)}]`,
                isBot: true,
                difficulty: diff,
                ready: true,
                ships: generateRandomFleet(),
                shotsFired: []
            });
        }

        if (room.players.length === 2) {
            room.phase = 'setup';
            room.statusText = 'Despliega tu flota en el radar y pulsa "¡Listo para Combate!"';
        } else {
            room.phase = 'lobby';
            room.statusText = `Sala ${cleanRoomId} creada. Comparte el código con tu amigo...`;
        }

        broadcastRoom(room);
    });

    socket.on('confirmFleet', ({ ships }) => {
        const room = rooms[socket.roomId];
        if (!room || room.phase !== 'setup') return;
        const player = room.players.find(p => p.id === socket.id);
        if (!player) return;

        const validation = validateFleetPlacement(ships);
        if (!validation.valid) {
            socket.emit('errorMsg', validation.reason);
            return;
        }

        player.ships = validation.ships;
        player.ready = true;

        const allReady = room.players.length === 2 && room.players.every(p => p.ready);
        if (allReady) {
            room.phase = 'battle';
            room.turnIndex = 0;
            room.statusText = `⚔️ ¡Combate iniciado! Turno de ${room.players[0].name}`;
            broadcastRoom(room);
            triggerBotTurnIfNeeded(room);
        } else {
            room.statusText = `${player.name} está listo. Esperando al rival...`;
            broadcastRoom(room);
        }
    });

    socket.on('fireShot', ({ r, c }) => {
        const room = rooms[socket.roomId];
        if (!room || room.phase !== 'battle') return;

        const shooter = room.players[room.turnIndex];
        if (!shooter || shooter.id !== socket.id) return;

        const target = room.players.find(p => p.id !== shooter.id);
        if (!target) return;

        const row = Number(r);
        const col = Number(c);
        if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return;

        const res = processShot(room, shooter, target, row, col);
        if (!res.valid) {
            socket.emit('errorMsg', res.reason);
        }
    });

    socket.on('rematch', () => {
        const room = rooms[socket.roomId];
        if (!room || room.players.length < 2) return;

        room.phase = 'setup';
        room.winnerId = null;
        room.lastEvent = null;
        room.turnIndex = 0;

        room.players.forEach(p => {
            p.shotsFired = [];
            if (p.isBot) {
                p.ships = generateRandomFleet();
                p.ready = true;
            } else {
                p.ships = [];
                p.ready = false;
            }
        });

        room.statusText = 'Nueva batalla: ubica tu flota nuevamente.';
        broadcastRoom(room);
    });

    // Chat de texto
    socket.on('chatMessage', (text) => {
        const room = rooms[socket.roomId];
        if (!room) return;
        const player = room.players.find(p => p.id === socket.id);
        const clean = String(text || '').trim().slice(0, 200);
        if (!clean) return;
        io.to(room.id).emit('chatMessage', {
            sender: player ? player.name : 'Comandante',
            text: clean
        });
    });

    // Señalización WebRTC para Chat de Voz
    socket.on('webrtc-offer', ({ to, offer }) => {
        io.to(to).emit('webrtc-offer', { from: socket.id, offer });
    });
    socket.on('webrtc-answer', ({ to, answer }) => {
        io.to(to).emit('webrtc-answer', { from: socket.id, answer });
    });
    socket.on('webrtc-ice-candidate', ({ to, candidate }) => {
        io.to(to).emit('webrtc-ice-candidate', { from: socket.id, candidate });
    });

    socket.on('disconnect', () => {
        const room = rooms[socket.roomId];
        if (!room) return;
        const leaving = room.players.find(p => p.id === socket.id);
        room.players = room.players.filter(p => p.id !== socket.id);
        socket.to(room.id).emit('user-left-voice', socket.id);

        if (room.players.filter(p => !p.isBot).length === 0) {
            delete rooms[room.roomId];
        } else {
            room.phase = 'lobby';
            room.statusText = `${leaving ? leaving.name : 'El rival'} abandonó la sala. Esperando nuevo jugador...`;
            broadcastRoom(room);
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`⚓ Servidor Batalla Naval corriendo en http://localhost:${PORT}`);
});
