/**
 * client.js — Main SPA controller (Nintendo 2001 chrome style)
 *
 * Integrasi:
 *  - Socket.IO real-time
 *  - Audio Manager (BGM per view, SFX per event)
 *  - Event delegation untuk click handler (anti re-render issue)
 *  - Optimized untuk Android (touch, compact)
 */

const Client = {
  socket: null,
  state: {
    view: 'lobby',
    selectedMode: '1v1',

    roomCode: null,
    roomMode: null,
    roomPlayers: [],
    roomCanStart: false,

    battleMode: null,
    battlePlayers: [],
    roundNumber: 1,
    maxRounds: 10,
    question: null,
    options: [],
    endsAt: null,
    answered: false,
    selectedAnswer: null,
    lastResult: null,
    matchEnd: null,

    pendingConfirm: null,

    // Daftar room yang tersedia (auto-detect setiap 3 detik dari server)
    availableRooms: [],
  },

  timerInterval: null,
  lastViewBGM: null,

  // ─── Init ─────────────────────────────────────────────
  init() {
    // Audio: diinisialisasi tapi TIDAK play BGM sampai user gesture
    if (typeof AudioManager !== 'undefined') AudioManager.init();

    this.socket = io({ transports: ['websocket', 'polling'] });

    this.bindSocketEvents();
    this.bindGlobalEvents(); // ← event delegation untuk SEMUA click
    this.render();

    console.log('[KanjiDuel] client initialized, socket:', this.socket.id);
  },

  // ─── Socket event subscriptions ─────────────────────
  bindSocketEvents() {
    const safe = (label, fn) => (data) => {
      try { fn(data); }
      catch (err) {
        console.error(`[KanjiDuel] error in ${label}:`, err);
        UI.toast('Error, coba refresh', { variant: 'error' });
      }
    };

    this.socket.on('room:update', safe('room:update', (state) => {
      if (this.state.view === 'room' && state.code === this.state.roomCode) {
        this.state.roomPlayers = state.players;
        this.state.roomCanStart = state.canStart;
        this.state.roomMode = state.mode;
        this.renderRoom();
      }
    }));

    // Server broadcast daftar room setiap 3 detik (hanya untuk yang di lobby)
    this.socket.on('room:list', safe('room:list', (list) => {
      this.state.availableRooms = list || [];
      // Update UI hanya jika di lobby
      if (this.state.view === 'lobby') {
        const container = document.getElementById('room-list');
        if (container) container.innerHTML = Views.roomList(this.state.availableRooms);
        const counter = document.getElementById('room-list-count');
        if (counter) counter.textContent = this.state.availableRooms.length;
      }
    }));

    this.socket.on('round:start', safe('round:start', (data) => {
      this.state.view = 'battle';
      this.state.battleMode = data.mode;
      this.state.battlePlayers = data.players;
      this.state.roundNumber = data.roundNumber;
      this.state.maxRounds = data.maxRounds;
      this.state.question = data.question;
      this.state.options = data.options;
      this.state.endsAt = data.endsAt;
      this.state.answered = false;
      this.state.selectedAnswer = null;
      this.state.lastResult = null;
      this.state.matchEnd = null;

      this.renderBattle();
      this.startTimer(data.endsAt);

      // Audio: BGM battle
      if (typeof AudioManager !== 'undefined') AudioManager.bgm('battle');
    }));

    this.socket.on('round:result', safe('round:result', (data) => {
      this.stopTimer();
      this.state.lastResult = data;
      this.state.battlePlayers = data.players;
      this.state.answered = true;
      this.renderBattle();

      // Audio: SFX berdasarkan hasil
      const myResult = data.results.find((r) => r.playerId === Client.socket?.id);
      if (myResult) {
        if (typeof AudioManager !== 'undefined') {
          if (myResult.shielded) AudioManager.sfx('shield');
          else if (!myResult.correct) AudioManager.sfx('wrong');
          else AudioManager.sfx('correct');
        }
      }
    }));

    this.socket.on('match:end', safe('match:end', (data) => {
      this.stopTimer();
      this.state.matchEnd = data;
      this.state.battlePlayers = data.finalPlayers;
      this.renderBattle();

      // Audio: victory/defeat BGM
      if (typeof AudioManager !== 'undefined') {
        const me = data.finalPlayers.find((p) => p.id === Client.socket?.id);
        if (data.winner === 'draw') {
          AudioManager.bgm('lobby'); // neutral, kembali ke lobby theme
          AudioManager.sfx('defeat');
        } else if (me?.team === data.winner) {
          AudioManager.bgm('victory');
          AudioManager.sfx('victory');
        } else {
          AudioManager.bgm('defeat');
          AudioManager.sfx('defeat');
        }
      }
    }));

    this.socket.on('error', (data) => {
      if (typeof AudioManager !== 'undefined') AudioManager.sfx('wrong');
      UI.toast(data.message || 'Terjadi kesalahan', { variant: 'error' });
    });

    this.socket.on('disconnect', () => {
      UI.toast('Koneksi terputus. Coba refresh.', { variant: 'error' });
    });
  },

  bindGlobalEvents() {
    // ─── Event delegation di document.body ─────────────
    // 1 listener untuk SEMUA click — robust terhadap re-render.
    document.body.addEventListener('click', (e) => {
      // Unlock audio context pada interaksi pertama
      if (typeof AudioManager !== 'undefined') AudioManager.unlock();

      const target = e.target;
      const handle = (fn) => {
        try { fn(); }
        catch (err) { console.error('[click] error:', err); }
      };

      // ── Audio toggle (top nav) ──
      if (target.closest('#btn-audio-toggle')) {
        handle(() => {
          if (typeof AudioManager !== 'undefined') {
            const muted = AudioManager.toggleMute();
            const icon = document.getElementById('audio-icon');
            if (icon) icon.textContent = muted ? '🔇' : '🔊';
          }
        });
        return;
      }

      // ── Home button ──
      if (target.closest('#nav-home')) {
        handle(() => this.resetToLobby());
        return;
      }

      // ── Mode pill (lobby) ──
      const modePill = target.closest('[data-mode]');
      if (modePill && !target.closest('.n-answer__btn')) {
        handle(() => {
          const mode = modePill.dataset.mode;
          if (['1v1', '2v2'].includes(mode)) {
            this.state.selectedMode = mode;
            // Re-render lobby untuk update mode pill
            if (this.state.view === 'lobby') this.renderLobby();
          }
        });
        return;
      }

      // ── Create room ──
      if (target.closest('#btn-create')) {
        handle(() => {
          const name = (UI.qs('#create-name')?.value || '').trim();
          if (!name) { UI.toast('Masukkan nama kamu dulu', { variant: 'error' }); return; }
          this.socket.emit('room:create', { mode: this.state.selectedMode, playerName: name }, (resp) => {
            if (!resp?.ok) { UI.toast(resp?.error || 'Gagal membuat room', { variant: 'error' }); return; }
            if (typeof AudioManager !== 'undefined') AudioManager.sfx('click');
            this.state.view = 'room';
            this.state.roomCode = resp.roomCode;
            this.state.roomMode = this.state.selectedMode;
            this.state.roomPlayers = [resp.player];
            this.state.roomCanStart = false;
            this.renderRoom();
            if (typeof AudioManager !== 'undefined') AudioManager.bgm('room');
          });
        });
        return;
      }

      // ── Join room ──
      if (target.closest('#btn-join')) {
        handle(() => {
          const code = (UI.qs('#join-code')?.value || '').trim().toUpperCase();
          const name = (UI.qs('#join-name')?.value || '').trim();
          if (!code) { UI.toast('Masukkan kode room', { variant: 'error' }); return; }
          if (!name) { UI.toast('Masukkan nama kamu', { variant: 'error' }); return; }
          this.socket.emit('room:join', { roomCode: code, playerName: name }, (resp) => {
            if (!resp?.ok) { UI.toast(resp?.error || 'Gagal join room', { variant: 'error' }); return; }
            if (typeof AudioManager !== 'undefined') AudioManager.sfx('click');
            this.state.view = 'room';
            this.state.roomCode = resp.roomCode;
            this.state.roomPlayers = [resp.player];
            this.state.roomCanStart = false;
            this.renderRoom();
            if (typeof AudioManager !== 'undefined') AudioManager.bgm('room');
          });
        });
        return;
      }

      // ── Answer button (battle) ──
      const answerBtn = target.closest('.n-answer__btn');
      if (answerBtn && !answerBtn.disabled) {
        handle(() => {
          if (this.state.answered || this.state.lastResult) return;
          const answer = answerBtn.dataset.answer;
          if (!answer) return;
          this.state.selectedAnswer = answer;
          this.state.answered = true;
          this.renderBattle();

          if (typeof AudioManager !== 'undefined') AudioManager.sfx('click');

          const emitTimeout = setTimeout(() => {
            UI.toast('Timeout - coba lagi', { variant: 'error' });
            this.state.answered = false;
            this.state.selectedAnswer = null;
            this.renderBattle();
          }, 5000);

          this.socket.emit('round:answer', { answer }, (resp) => {
            clearTimeout(emitTimeout);
            if (!resp?.ok) {
              UI.toast(resp?.error || 'Gagal mengirim jawaban', { variant: 'error' });
              this.state.answered = false;
              this.state.selectedAnswer = null;
              this.renderBattle();
            }
          });
        });
        return;
      }

      // ── Ready toggle ──
      if (target.closest('#btn-ready')) {
        handle(() => {
          if (typeof AudioManager !== 'undefined') AudioManager.sfx('click');
          this.socket.emit('room:toggleReady', (resp) => {
            if (!resp?.ok) UI.toast(resp?.error || 'Gagal toggle siap', { variant: 'error' });
          });
        });
        return;
      }

      // ── Start match ──
      if (target.closest('#btn-start')) {
        handle(() => {
          console.log('[KanjiDuel] Start clicked, canStart=', this.state.roomCanStart);
          if (!this.state.roomCanStart) {
            UI.toast('Belum semua pemain siap', { variant: 'error' });
            return;
          }
          if (typeof AudioManager !== 'undefined') AudioManager.sfx('shield');
          this.socket.emit('match:start', (resp) => {
            console.log('[KanjiDuel] match:start response', resp);
            if (!resp?.ok) UI.toast(resp?.error || 'Gagal memulai pertandingan', { variant: 'error' });
          });
        });
        return;
      }

      // ── Leave room ──
      if (target.closest('#btn-leave')) {
        handle(() => {
          this.showConfirm({
            title: 'Keluar dari Room?',
            message: 'Kamu akan kembali ke lobby. Pemain lain akan melihat slot kosong.',
            confirmText: 'Ya, keluar',
            cancelText: 'Batal',
            danger: false,
            onConfirm: () => {
              if (typeof AudioManager !== 'undefined') AudioManager.sfx('click');
              this.performLeave();
            },
          });
        });
        return;
      }

      // ── Leave battle ──
      if (target.closest('#btn-leave-battle')) {
        handle(() => {
          this.showConfirm({
            title: 'Keluar dari Pertandingan?',
            message: 'Tim kamu akan langsung kalah. Yakin?',
            confirmText: 'Ya, keluar',
            cancelText: 'Lanjut main',
            danger: true,
            onConfirm: () => {
              this.socket.emit('room:leave');
              this.resetToLobby();
            },
          });
        });
        return;
      }

      // ── Back to lobby ──
      if (target.closest('#btn-back-lobby')) {
        handle(() => {
          if (typeof AudioManager !== 'undefined') AudioManager.bgm('lobby');
          this.socket.emit('room:leave');
          this.resetToLobby();
        });
        return;
      }

      // ── Confirm OK ──
      if (target.closest('#btn-confirm-ok')) {
        handle(() => {
          const cb = this.state.pendingConfirm?.onConfirm;
          this.state.pendingConfirm = null;
          this.state.view = this.state.pendingConfirmReturnView;
          this.state.pendingConfirmReturnView = null;
          if (cb) cb();
          this.render();
        });
        return;
      }

      // ── Confirm Cancel ──
      if (target.closest('#btn-confirm-cancel')) {
        handle(() => {
          this.state.pendingConfirm = null;
          this.state.view = this.state.pendingConfirmReturnView;
          this.state.pendingConfirmReturnView = null;
          this.render();
        });
        return;
      }
    });

    // ─── Keyboard Enter shortcut ─────────────────
    document.body.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (UI.qs('#join-code') === document.activeElement || UI.qs('#join-name') === document.activeElement) {
          UI.qs('#btn-join')?.click();
        } else if (UI.qs('#create-name') === document.activeElement) {
          UI.qs('#btn-create')?.click();
        } else if (this.state.view === 'battle' && !this.state.answered) {
          UI.qs('.n-answer__btn:not([disabled])')?.click();
        }
      }
    });
  },

  // ════════════════════════════════════════════════════════════
  // Render
  // ════════════════════════════════════════════════════════════
  render() {
    switch (this.state.view) {
      case 'lobby': this.renderLobby(); break;
      case 'room': this.renderRoom(); break;
      case 'battle': this.renderBattle(); break;
      case 'confirm': this.renderConfirm(); break;
      default: this.renderLobby();
    }
  },

  renderLobby() {
    document.getElementById('app').innerHTML = Views.lobby(this.state);
    // BGM lobby (hanya jika pindah dari view lain)
    if (typeof AudioManager !== 'undefined' && this.lastViewBGM !== 'lobby') {
      AudioManager.bgm('lobby');
      this.lastViewBGM = 'lobby';
    }
  },

  renderRoom() {
    document.getElementById('app').innerHTML = Views.room({
      code: this.state.roomCode,
      mode: this.state.roomMode,
      players: this.state.roomPlayers,
      capacity: this.state.roomMode === '2v2' ? 4 : 2,
      canStart: this.state.roomCanStart,
    });
    if (typeof AudioManager !== 'undefined' && this.lastViewBGM !== 'room') {
      AudioManager.bgm('room');
      this.lastViewBGM = 'room';
    }
  },

  renderBattle() {
    document.getElementById('app').innerHTML = Views.battle({
      roomCode: this.state.roomCode,
      mode: this.state.battleMode,
      players: this.state.battlePlayers,
      roundNumber: this.state.roundNumber,
      maxRounds: this.state.maxRounds,
      question: this.state.question,
      options: this.state.options,
      answered: this.state.answered,
      selectedAnswer: this.state.selectedAnswer,
      lastResult: this.state.lastResult,
      matchEnd: this.state.matchEnd,
    });
    if (typeof AudioManager !== 'undefined' && this.lastViewBGM !== 'battle') {
      AudioManager.bgm('battle');
      this.lastViewBGM = 'battle';
    }

    if (this.state.endsAt && !this.state.lastResult && !this.state.matchEnd) {
      this.startTimer(this.state.endsAt);
    } else {
      this.stopTimer();
    }
  },

  renderConfirm() {
    if (!this.state.pendingConfirm) {
      this.state.view = this.state.pendingConfirmReturnView || 'lobby';
      return this.render();
    }
    document.getElementById('app').innerHTML = Views.confirmDialog(this.state.pendingConfirm);
  },

  // ════════════════════════════════════════════════════════════
  // Helpers
  // ════════════════════════════════════════════════════════════
  performLeave() {
    this.socket.emit('room:leave', () => {
      this.resetToLobby();
    });
  },

  showConfirm(opts) {
    this.state.pendingConfirm = opts;
    this.state.pendingConfirmReturnView = this.state.view;
    this.state.view = 'confirm';
    this.render();
  },

  startTimer(endsAt) {
    this.stopTimer();
    const tick = () => {
      const remaining = Math.max(0, (endsAt - Date.now()) / 1000);
      const el = UI.qs('#battle-timer');
      if (!el) return;
      el.textContent = UI.formatSeconds(remaining);
      if (remaining <= 1.5) {
        el.classList.add('n-timer--warning');
        // Tick SFX setiap detik saat warning
        if (typeof AudioManager !== 'undefined' && Math.floor(remaining) !== this._lastTickSec) {
          this._lastTickSec = Math.floor(remaining);
          AudioManager.sfx('tick');
        }
      } else {
        el.classList.remove('n-timer--warning');
      }
      if (remaining <= 0) {
        this.stopTimer();
        // Bomb explosion saat timer habis tanpa jawaban
        if (typeof AudioManager !== 'undefined' && !this.state.answered) {
          AudioManager.sfx('explosion');
        }
      }
    };
    tick();
    this.timerInterval = setInterval(tick, 100);
  },

  stopTimer() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  },

  resetToLobby() {
    this.stopTimer();
    this.state.view = 'lobby';
    this.state.roomCode = null;
    this.state.roomMode = null;
    this.state.roomPlayers = [];
    this.state.roomCanStart = false;
    this.state.battleMode = null;
    this.state.battlePlayers = [];
    this.state.question = null;
    this.state.options = [];
    this.state.endsAt = null;
    this.state.answered = false;
    this.state.selectedAnswer = null;
    this.state.lastResult = null;
    this.state.matchEnd = null;
    this.state.pendingConfirm = null;
    this.state.pendingConfirmReturnView = null;
    this.lastViewBGM = null; // Reset agar BGM lobby play saat kembali
    this.render();
  },
};

// ─── Boot ─────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => Client.init());
