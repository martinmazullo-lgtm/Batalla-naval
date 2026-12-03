const socket = io();

const BOARD_SIZE = 10;
const FLEET_TEMPLATE = [
    { id: 'carrier', name: 'Portaaviones', size: 5 },
    { id: 'battleship', name: 'Acorazado', size: 4 },
    { id: 'cruiser', name: 'Crucero', size: 3 },
    { id: 'submarine', name: 'Submarino', size: 3 },
    { id: 'destroyer', name: 'Destructor', size: 2 }
];

let gameState = null;
let sfxEnabled = true;
let lastAnimatedEventId = null;

// Estado de despliegue local (fase 'setup')
let draftShips = [];
let selectedShipId = 'carrier';
let currentOrientation = 'H'; // 'H' o 'V'
let hoverCell = null;

// WebRTC Audio
let localStream = null;
let micEnabled = false;
const peerConnections = {};
const rtcConfig = {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

// =========================================================================
// SINTETIZADOR DE SONIDOS NAVALES (WEB AUDIO API - SIN ARCHIVOS EXTERNOS)
// =========================================================================
let audioCtx = null;
function playNavalSound(type) {
    if (!sfxEnabled) return;
    try {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') audioCtx.resume();

        const now = audioCtx.currentTime;
        if (type === 'miss') {
            // Salpicadura de agua
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(520, now);
            osc.frequency.exponentialRampToValueAtTime(140, now + 0.28);
            gain.gain.setValueAtTime(0.18, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(now);
            osc.stop(now + 0.3);
        } else if (type === 'hit' || type === 'sunk') {
            // Explosión grave con ruido blanco filtrado
            const bufferSize = audioCtx.sampleRate * (type === 'sunk' ? 0.85 : 0.45);
            const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < bufferSize; i++) {
                data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (audioCtx.sampleRate * (type === 'sunk' ? 0.25 : 0.12)));
            }
            const noise = audioCtx.createBufferSource();
            noise.buffer = buffer;

            const filter = audioCtx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.setValueAtTime(type === 'sunk' ? 260 : 380, now);

            const gain = audioCtx.createGain();
            gain.gain.setValueAtTime(type === 'sunk' ? 0.5 : 0.35, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + (type === 'sunk' ? 0.85 : 0.45));

            noise.connect(filter);
            filter.connect(gain);
            gain.connect(audioCtx.destination);
            noise.start(now);
        }
    } catch (e) {}
}

// =========================================================================
// INICIO DE SALA Y CONTROLES DE DESPLIEGUE
// =========================================================================
document.getElementById('btnJoinFriend').onclick = () => enterRoom(false);
document.getElementById('btnJoinBot').onclick = () => enterRoom(true);
document.getElementById('btnLeave').onclick = () => location.reload();
document.getElementById('btnRematch').onclick = () => {
    document.getElementById('endModal').classList.add('hidden');
    draftShips = [];
    selectedShipId = 'carrier';
    socket.emit('rematch');
};

document.getElementById('btnSound').onclick = (e) => {
    sfxEnabled = !sfxEnabled;
    e.target.textContent = sfxEnabled ? '🔊 SFX' : '🔇 SFX';
};

function enterRoom(vsBot) {
    const playerName = document.getElementById('playerNameInput').value.trim() || 'Capitán';
    const roomId = document.getElementById('roomIdInput').value.trim() || 'ATLANTICO-1';
    const botDifficulty = document.getElementById('botDifficultySelect').value;

    document.getElementById('displayRoomId').textContent = roomId.toUpperCase();
    document.getElementById('lobbyModal').classList.add('hidden');

    socket.emit('joinRoom', { roomId, playerName, vsBot, botDifficulty });
}

document.getElementById('btnRotate').onclick = () => {
    currentOrientation = currentOrientation === 'H' ? 'V' : 'H';
    document.getElementById('orientationLabel').textContent = currentOrientation === 'H' ? 'Horizontal' : 'Vertical';
    renderBoards();
};

document.getElementById('btnRandom').onclick = () => {
    draftShips = generateLocalRandomFleet();
    selectedShipId = null;
    renderSetupDock();
    renderBoards();
};

document.getElementById('btnReady').onclick = () => {
    if (draftShips.length !== FLEET_TEMPLATE.length) return;
    socket.emit('confirmFleet', { ships: draftShips });
};

function generateLocalRandomFleet() {
    while (true) {
        const occupied = new Set();
        const result = [];
        let ok = true;

        for (const tmpl of FLEET_TEMPLATE) {
            let placed = false;
            for (let attempt = 0; attempt < 150; attempt++) {
                const orientation = Math.random() < 0.5 ? 'H' : 'V';
                const maxR = orientation === 'V' ? BOARD_SIZE - tmpl.size : BOARD_SIZE - 1;
                const maxC = orientation === 'H' ? BOARD_SIZE - tmpl.size : BOARD_SIZE - 1;
                const row = Math.floor(Math.random() * (maxR + 1));
                const col = Math.floor(Math.random() * (maxC + 1));

                if (canPlaceDraftShip(tmpl.id, row, col, tmpl.size, orientation, occupied)) {
                    for (let i = 0; i < tmpl.size; i++) {
                        const r = orientation === 'V' ? row + i : row;
                        const c = orientation === 'H' ? col + i : col;
                        occupied.add(`${r},${c}`);
                    }
                    result.push({
                        id: tmpl.id,
                        name: tmpl.name,
                        size: tmpl.size,
                        row,
                        col,
                        orientation
                    });
                    placed = true;
                    break;
                }
            }
            if (!placed) {
                ok = false;
                break;
            }
        }
        if (ok) return result;
    }
}

function getOccupiedSet(excludeShipId = null) {
    const set = new Set();
    draftShips.forEach(s => {
        if (s.id === excludeShipId) return;
        for (let i = 0; i < s.size; i++) {
            const r = s.orientation === 'V' ? s.row + i : s.row;
            const c = s.orientation === 'H' ? s.col + i : s.col;
            set.add(`${r},${c}`);
        }
    });
    return set;
}

function canPlaceDraftShip(shipId, row, col, size, orientation, customOccupied = null) {
    const occupied = customOccupied || getOccupiedSet(shipId);
    for (let i = 0; i < size; i++) {
        const r = orientation === 'V' ? row + i : row;
        const c = orientation === 'H' ? col + i : col;
        if (r < 0 || r >= BOARD_SIZE || c < 0 || c >= BOARD_SIZE) return false;
        if (occupied.has(`${r},${c}`)) return false;
    }
    return true;
}

function placeDraftShipAt(r, c) {
    if (!selectedShipId) return;
    const tmpl = FLEET_TEMPLATE.find(s => s.id === selectedShipId);
    if (!tmpl) return;

    if (!canPlaceDraftShip(tmpl.id, r, c, tmpl.size, currentOrientation)) {
        showToast('Posición inválida o superpuesta.');
        return;
    }

    draftShips = draftShips.filter(s => s.id !== tmpl.id);
    draftShips.push({
        id: tmpl.id,
        name: tmpl.name,
        size: tmpl.size,
        row: r,
        col: c,
        orientation: currentOrientation
    });

    // Seleccionar automáticamente el siguiente barco sin colocar
    const nextUnplaced = FLEET_TEMPLATE.find(t => !draftShips.some(d => d.id === t.id));
    selectedShipId = nextUnplaced ? nextUnplaced.id : null;

    renderSetupDock();
    renderBoards();
}

function renderSetupDock() {
    const dock = document.getElementById('shipDock');
    dock.innerHTML = '';

    FLEET_TEMPLATE.forEach(tmpl => {
        const isPlaced = draftShips.some(s => s.id === tmpl.id);
        const btn = document.createElement('div');
        btn.className = 'dock-ship';
        if (isPlaced) btn.classList.add('placed');
        if (selectedShipId === tmpl.id) btn.classList.add('selected');
        btn.textContent = `${tmpl.name} (${tmpl.size})`;
        btn.onclick = () => {
            selectedShipId = tmpl.id;
            renderSetupDock();
        };
        dock.appendChild(btn);
    });

    document.getElementById('btnReady').disabled = draftShips.length !== FLEET_TEMPLATE.length;
}

// =========================================================================
// RECEPCIÓN DE ESTADO DESDE EL SERVIDOR
// =========================================================================
socket.on('gameState', (state) => {
    gameState = state;

    // Sonido y animación cuando ocurre un disparo nuevo
    if (state.lastEvent && state.lastEvent.id !== lastAnimatedEventId) {
        lastAnimatedEventId = state.lastEvent.id;
        playNavalSound(state.lastEvent.result);

        if (state.lastEvent.result === 'hit' || state.lastEvent.result === 'sunk') {
            const targetBoardId = state.lastEvent.targetId === state.myId ? 'myBoard' : 'enemyBoard';
            const boardEl = document.getElementById(targetBoardId);
            boardEl.classList.remove('shake-impact');
            void boardEl.offsetWidth;
            boardEl.classList.add('shake-impact');
        }
    }

    renderAll();
});

socket.on('errorMsg', (msg) => showToast(msg));

function showToast(msg) {
    const el = document.getElementById('toastMsg');
    el.textContent = msg;
    el.classList.remove('hidden');
    setTimeout(() => el.classList.add('hidden'), 2800);
}

function renderAll() {
    if (!gameState) return;

    document.getElementById('statusBanner').textContent = gameState.statusText;
    document.getElementById('myNameLabel').textContent = `${gameState.me.name} (Tú)`;

    const setupToolbar = document.getElementById('setupToolbar');
    if (gameState.phase === 'setup' && !gameState.me.ready) {
        setupToolbar.classList.remove('hidden');
        renderSetupDock();
    } else {
        setupToolbar.classList.add('hidden');
    }

    // Contadores de barcos propios
    const myShips = gameState.me.ready ? gameState.me.ships : draftShips;
    const myAlive = myShips.filter(s => !s.sunk).length;
    document.getElementById('myFleetCounter').textContent = gameState.phase === 'setup'
        ? `${draftShips.length}/5 desplegados`
        : `${myAlive}/5 a flote`;

    // Información del rival
    const opp = gameState.opponent;
    if (opp) {
        document.getElementById('oppNameLabel').textContent = opp.name;
        const oppAlive = opp.totalShips - opp.sunkCount;
        document.getElementById('oppFleetCounter').textContent = gameState.phase === 'setup'
            ? (opp.ready ? '✅ Listo' : '⏳ Ubicando flota...')
            : `${oppAlive}/${opp.totalShips} a flote`;
    } else {
        document.getElementById('oppNameLabel').textContent = 'Esperando rival...';
        document.getElementById('oppFleetCounter').textContent = '-';
    }

    // Indicador de turno en radar enemigo
    const radarHint = document.getElementById('radarHint');
    if (gameState.phase === 'battle') {
        if (gameState.turnPlayerId === gameState.myId) {
            radarHint.textContent = '🎯 ¡TU TURNO! Haz clic en una casilla enemiga para disparar.';
            radarHint.style.color = '#4ade80';
        } else {
            radarHint.textContent = '⏳ Turno del rival... Preparando defensas.';
            radarHint.style.color = '#fbbf24';
        }
    } else if (gameState.phase === 'setup') {
        radarHint.textContent = 'Selecciona un barco arriba y haz clic en tu tablero para ubicarlo.';
        radarHint.style.color = '#7dd3fc';
    } else {
        radarHint.textContent = '';
    }

    // Modal de fin de partida
    const endModal = document.getElementById('endModal');
    if (gameState.phase === 'ended') {
        const iWon = gameState.winnerId === gameState.myId;
        document.getElementById('endIcon').textContent = iWon ? '🏆' : '💥';
        document.getElementById('endTitle').textContent = iWon ? '¡VICTORIA NAVAL!' : 'FLOTA HUNDIDA';
        document.getElementById('endSubtitle').textContent = gameState.statusText;
        endModal.classList.remove('hidden');
    } else {
        endModal.classList.add('hidden');
    }

    renderBoards();
    renderEnemySunkBadges();
}

function renderBoards() {
    if (!gameState) return;

    // 1. TABLERO PROPIO
    const myShipsToDraw = gameState.me.ready ? gameState.me.ships : draftShips;
    buildGrid('myBoard', {
        isEnemy: false,
        ships: myShipsToDraw,
        shots: gameState.me.incomingShots || [],
        interactiveSetup: gameState.phase === 'setup' && !gameState.me.ready
    });

    // 2. TABLERO ENEMIGO
    const isMyAttackTurn = gameState.phase === 'battle' && gameState.turnPlayerId === gameState.myId;
    buildGrid('enemyBoard', {
        isEnemy: true,
        ships: gameState.opponent ? gameState.opponent.revealedShips : [],
        shots: gameState.opponent ? gameState.opponent.myShots : [],
        interactiveAttack: isMyAttackTurn
    });
}

function buildGrid(containerId, opts) {
    const container = document.getElementById(containerId);
    container.innerHTML = '';

    if (opts.interactiveAttack) container.classList.add('active-turn');
    else container.classList.remove('active-turn');

    // Esquina superior izquierda vacía
    const corner = document.createElement('div');
    corner.className = 'coord-header';
    container.appendChild(corner);

    // Encabezados de columnas 1..10
    for (let c = 0; c < BOARD_SIZE; c++) {
        const colHead = document.createElement('div');
        colHead.className = 'coord-header';
        colHead.textContent = c + 1;
        container.appendChild(colHead);
    }

    const shotMap = new Map();
    opts.shots.forEach(s => shotMap.set(`${s.r},${s.c}`, s));

    // Previsualización de barco durante el despliegue
    const previewCells = new Set();
    let previewValid = false;
    if (opts.interactiveSetup && hoverCell && selectedShipId) {
        const tmpl = FLEET_TEMPLATE.find(s => s.id === selectedShipId);
        if (tmpl) {
            previewValid = canPlaceDraftShip(tmpl.id, hoverCell.r, hoverCell.c, tmpl.size, currentOrientation);
            for (let i = 0; i < tmpl.size; i++) {
                const pr = currentOrientation === 'V' ? hoverCell.r + i : hoverCell.r;
                const pc = currentOrientation === 'H' ? hoverCell.c + i : hoverCell.c;
                previewCells.add(`${pr},${pc}`);
            }
        }
    }

    for (let r = 0; r < BOARD_SIZE; r++) {
        const rowHead = document.createElement('div');
        rowHead.className = 'coord-header';
        rowHead.textContent = String.fromCharCode(65 + r);
        container.appendChild(rowHead);

        for (let c = 0; c < BOARD_SIZE; c++) {
            const cell = document.createElement('div');
            cell.className = 'cell';
            const key = `${r},${c}`;

            if (previewCells.has(key)) {
                cell.classList.add(previewValid ? 'preview-valid' : 'preview-invalid');
            }

            const shot = shotMap.get(key);
            if (shot) {
                cell.classList.add('shot-done');
                const marker = document.createElement('div');
                if (shot.result === 'miss') {
                    marker.className = 'marker marker-miss';
                } else {
                    marker.className = 'marker marker-hit';
                    // Si es impacto previo (no el último disparo recién explotado), mostrar fuego continuo
                    const isLatest = gameState.lastEvent && gameState.lastEvent.r === r && gameState.lastEvent.c === c &&
                                     ((opts.isEnemy && gameState.lastEvent.shooterId === gameState.myId) ||
                                      (!opts.isEnemy && gameState.lastEvent.targetId === gameState.myId));
                    if (!isLatest) {
                        marker.classList.add('burning');
                    }
                }
                cell.appendChild(marker);
            }

            if (opts.interactiveSetup) {
                cell.onmouseenter = () => {
                    hoverCell = { r, c };
                    renderBoards();
                };
                cell.onclick = () => placeDraftShipAt(r, c);
            } else if (opts.interactiveAttack && !shot) {
                cell.onclick = () => {
                    socket.emit('fireShot', { r, c });
                };
            }

            container.appendChild(cell);
        }
    }

    // Dibujar los barcos visuales animados encima de la cuadrícula
    opts.ships.forEach(ship => {
        const shipEl = document.createElement('div');
        shipEl.className = 'ship-overlay';
        if (ship.sunk) shipEl.classList.add('sunk-ship');

        // Cada celda mide 34px + 2px de gap = 36px; encabezado mide 24px + 2px = 26px
        const cellStep = 36;
        const headerOffset = 26;
        const topPx = headerOffset + ship.row * cellStep;
        const leftPx = headerOffset + ship.col * cellStep;
        const lengthPx = ship.size * 34 + (ship.size - 1) * 2;

        shipEl.style.top = `${topPx}px`;
        shipEl.style.left = `${leftPx}px`;
        if (ship.orientation === 'H') {
            shipEl.style.width = `${lengthPx}px`;
            shipEl.style.height = `34px`;
        } else {
            shipEl.style.width = `34px`;
            shipEl.style.height = `${lengthPx}px`;
        }

        const hull = document.createElement('div');
        hull.className = 'ship-hull';
        if (ship.orientation === 'V') hull.style.flexDirection = 'column';

        for (let i = 0; i < ship.size; i++) {
            const turret = document.createElement('span');
            turret.className = 'ship-turret';
            hull.appendChild(turret);
        }

        shipEl.appendChild(hull);
        container.appendChild(shipEl);
    });
}

function renderEnemySunkBadges() {
    const box = document.getElementById('enemyShipsStatus');
    box.innerHTML = '';
    if (!gameState || !gameState.opponent) return;

    gameState.opponent.revealedShips.filter(s => s.sunk).forEach(ship => {
        const span = document.createElement('span');
        span.className = 'sunk-badge';
        span.textContent = `☠️ ${ship.name} (${ship.size})`;
        box.appendChild(span);
    });
}

// =========================================================================
// CHAT DE TEXTO
// =========================================================================
document.getElementById('chatForm').onsubmit = (e) => {
    e.preventDefault();
    const input = document.getElementById('chatInput');
    if (!input.value.trim()) return;
    socket.emit('chatMessage', input.value.trim());
    input.value = '';
};

socket.on('chatMessage', ({ sender, text }) => {
    const log = document.getElementById('chatMessages');
    const row = document.createElement('div');
    row.innerHTML = `<strong style="color:#38bdf8">${sender}:</strong> ${text}`;
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
});

// =========================================================================
// CHAT DE VOZ EN TIEMPO REAL (WEBRTC PEER-TO-PEER)
// =========================================================================
const btnMic = document.getElementById('btnMic');
btnMic.onclick = async () => {
    if (!localStream) {
        try {
            localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            micEnabled = true;
            updateMicButton();
            Object.keys(peerConnections).forEach(peerId => {
                localStream.getTracks().forEach(track => peerConnections[peerId].addTrack(track, localStream));
            });
        } catch (err) {
            showToast('No se pudo activar el micrófono. Revisa los permisos del navegador.');
        }
    } else {
        micEnabled = !micEnabled;
        localStream.getAudioTracks()[0].enabled = micEnabled;
        updateMicButton();
    }
};

function updateMicButton() {
    const label = document.getElementById('micLabel');
    if (micEnabled) {
        btnMic.classList.remove('muted');
        btnMic.classList.add('active');
        label.textContent = 'Voz ON';
    } else {
        btnMic.classList.remove('active');
        btnMic.classList.add('muted');
        label.textContent = 'Voz OFF';
    }
}

function createPeerConnection(peerId) {
    const pc = new RTCPeerConnection(rtcConfig);
    peerConnections[peerId] = pc;

    if (localStream) {
        localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
    }

    pc.onicecandidate = (event) => {
        if (event.candidate) {
            socket.emit('webrtc-ice-candidate', { to: peerId, candidate: event.candidate });
        }
    };

    pc.ontrack = (event) => {
        let audioEl = document.getElementById(`audio_${peerId}`);
        if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.id = `audio_${peerId}`;
            audioEl.autoplay = true;
            document.getElementById('remoteAudios').appendChild(audioEl);
        }
        audioEl.srcObject = event.streams[0];
    };

    return pc;
}

socket.on('user-joined-voice', async (peerId) => {
    const pc = createPeerConnection(peerId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('webrtc-offer', { to: peerId, offer });
});

socket.on('webrtc-offer', async ({ from, offer }) => {
    const pc = createPeerConnection(from);
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('webrtc-answer', { to: from, answer });
});

socket.on('webrtc-answer', async ({ from, answer }) => {
    const pc = peerConnections[from];
    if (pc) await pc.setRemoteDescription(new RTCSessionDescription(answer));
});

socket.on('webrtc-ice-candidate', async ({ from, candidate }) => {
    const pc = peerConnections[from];
    if (pc) await pc.addIceCandidate(new RTCIceCandidate(candidate));
});

socket.on('user-left-voice', (peerId) => {
    if (peerConnections[peerId]) {
        peerConnections[peerId].close();
        delete peerConnections[peerId];
    }
    const audioEl = document.getElementById(`audio_${peerId}`);
    if (audioEl) audioEl.remove();
});
