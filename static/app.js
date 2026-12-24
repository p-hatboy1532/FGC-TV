(() => {
  "use strict";

  const state = {
    videos: [],
    playedInCycle: new Set(),
    unembeddableIds: new Set(),
    currentVideo: null,
    player: null,
    playerReady: false,
    isPlaying: false,
    isMuted: false,
    hasAutoStarted: false,
    consecutiveErrors: 0,
    hudTimer: null,
  };

  const els = {
    stage: document.getElementById("stage"),
    hud: document.getElementById("hud"),
    hudTrigger: document.getElementById("hud-trigger"),
    poolBadge: document.getElementById("pool-badge"),
    overlay: document.getElementById("player-overlay"),
    spinner: document.getElementById("overlay-spinner"),
    overlayMsg: document.getElementById("overlay-message"),
    unmutePill: document.getElementById("unmute-pill"),
    nextBtn: document.getElementById("next-btn"),
    pauseBtn: document.getElementById("pause-btn"),
    muteBtn: document.getElementById("mute-btn"),
    fullscreenBtn: document.getElementById("fullscreen-btn"),
    nowPlayingLink: document.getElementById("now-playing-link"),
  };

  function showHudTemporarily(ms = 3200) {
    els.hud.classList.add("is-visible");
    if (state.hudTimer) clearTimeout(state.hudTimer);
    state.hudTimer = setTimeout(() => {
      if (!els.hud.matches(":hover")) {
        els.hud.classList.remove("is-visible");
      }
    }, ms);
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      els.stage.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  function pickNextVideo(rng = Math.random) {
    const playable = state.videos.filter((v) => !state.unembeddableIds.has(v.id));
    if (playable.length === 0) return null;
    if (playable.length === 1) return playable[0];

    const currentId = state.currentVideo ? state.currentVideo.id : null;
    let candidates = playable.filter((v) => !state.playedInCycle.has(v.id));

    if (candidates.length === 0) {
      state.playedInCycle.clear();
      candidates = playable.filter((v) => v.id !== currentId);
    } else if (candidates.length > 1 && currentId) {
      candidates = candidates.filter((v) => v.id !== currentId);
    }

    if (candidates.length === 0) candidates = playable;
    return candidates[Math.floor(rng() * candidates.length)];
  }

  function updateUI() {
    const hasPlayer = state.playerReady && Boolean(state.player);
    const hasVideos = state.videos.length > 0;

    els.nextBtn.disabled = !hasPlayer || !hasVideos;
    els.pauseBtn.disabled = !hasPlayer || !state.currentVideo;
    els.muteBtn.disabled = !hasPlayer || !state.currentVideo;

    els.pauseBtn.textContent = state.isPlaying ? "⏸ Pause" : "▶ Resume";
    els.muteBtn.textContent = state.isMuted ? "🔇 Unmute" : "🔊 Mute";
    els.fullscreenBtn.textContent = document.fullscreenElement ? "🗗" : "⛶";

    if (hasVideos) {
      els.poolBadge.textContent = `${state.playedInCycle.size} / ${state.videos.length}`;
    }
  }

  function setOverlay(visible, message = "", showSpinner = true) {
    els.overlay.classList.toggle("hidden", !visible);
    if (message) els.overlayMsg.textContent = message;
    els.spinner.classList.toggle("hidden", !showSpinner);
  }

  function unmutePlayer() {
    if (!state.player || typeof state.player.unMute !== "function") return;
    state.player.unMute();
    state.isMuted = false;
    els.unmutePill.classList.add("hidden");
    updateUI();
  }

  function playNext({ userInitiated = false } = {}) {
    if (!state.playerReady || state.videos.length === 0) return;

    if (userInitiated && state.isMuted && !els.unmutePill.classList.contains("hidden")) {
      unmutePlayer();
    }

    const next = pickNextVideo();
    if (!next) {
      setOverlay(true, "No playable videos found.", false);
      return;
    }

    state.currentVideo = next;
    state.playedInCycle.add(next.id);

    els.nowPlayingLink.textContent = next.title;
    els.nowPlayingLink.title = next.title;
    els.nowPlayingLink.href = next.url;

    setOverlay(false);
    state.player.loadVideoById(next.id);
    updateUI();
    showHudTemporarily(3500);
  }

  function maybeAutoStart() {
    if (state.hasAutoStarted || !state.playerReady || state.videos.length === 0) return;
    state.hasAutoStarted = true;

    if (typeof state.player.mute === "function") {
      state.player.mute();
      state.isMuted = true;
      els.unmutePill.classList.remove("hidden");
    }
    playNext({ userInitiated: false });
  }

  function handleStateChange(event) {
    const YTState = window.YT ? window.YT.PlayerState : null;
    if (!YTState) return;

    if (event.data === YTState.PLAYING) {
      state.isPlaying = true;
      state.consecutiveErrors = 0;
      setOverlay(false);
      if (typeof state.player.isMuted === "function") {
        state.isMuted = Boolean(state.player.isMuted());
      }
      updateUI();
    } else if (event.data === YTState.PAUSED) {
      state.isPlaying = false;
      updateUI();
      showHudTemporarily(4000);
    } else if (event.data === YTState.ENDED) {
      state.isPlaying = false;
      updateUI();
      playNext({ userInitiated: false });
    }
  }

  function handleError() {
    if (state.currentVideo) {
      state.unembeddableIds.add(state.currentVideo.id);
    }
    state.consecutiveErrors += 1;

    if (
      state.consecutiveErrors >= Math.max(state.videos.length, 1) ||
      state.unembeddableIds.size >= state.videos.length
    ) {
      setOverlay(true, "Unable to play videos from this channel.", false);
      return;
    }
    playNext({ userInitiated: false });
  }

  window.onYouTubeIframeAPIReady = () => {
    state.player = new window.YT.Player("yt-player", {
      width: "100%",
      height: "100%",
      playerVars: {
        autoplay: 1,
        controls: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        origin: window.location.origin,
      },
      events: {
        onReady: () => {
          state.playerReady = true;
          updateUI();
          maybeAutoStart();
        },
        onStateChange: handleStateChange,
        onError: handleError,
      },
    });
  };

  async function loadPool() {
    try {
      const resp = await fetch("/api/videos");
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      state.videos = data.videos || [];
      updateUI();
      maybeAutoStart();
    } catch (err) {
      setOverlay(true, err.message || "Failed to load videos.", false);
      els.poolBadge.textContent = "Error";
    }
  }

  els.nextBtn.addEventListener("click", () => playNext({ userInitiated: true }));
  els.pauseBtn.addEventListener("click", () => {
    if (!state.player || !state.currentVideo) return;
    if (state.isPlaying) state.player.pauseVideo();
    else state.player.playVideo();
  });
  els.muteBtn.addEventListener("click", () => {
    if (!state.player) return;
    if (state.isMuted) unmutePlayer();
    else {
      state.player.mute();
      state.isMuted = true;
      updateUI();
    }
  });
  els.unmutePill.addEventListener("click", unmutePlayer);
  els.fullscreenBtn.addEventListener("click", toggleFullscreen);

  els.hudTrigger.addEventListener("mouseenter", () => showHudTemporarily(3500));
  document.addEventListener("mousemove", () => showHudTemporarily(3000));
  document.addEventListener("touchstart", () => showHudTemporarily(3500), { passive: true });
  document.addEventListener("fullscreenchange", updateUI);

  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    const key = e.key.toLowerCase();
    if (key === "n" || e.key === "ArrowRight") {
      playNext({ userInitiated: true });
    } else if (key === " " || key === "k") {
      e.preventDefault();
      if (state.player && state.currentVideo) {
        if (state.isPlaying) state.player.pauseVideo();
        else state.player.playVideo();
      }
    } else if (key === "m") {
      if (state.player) {
        if (state.isMuted) unmutePlayer();
        else {
          state.player.mute();
          state.isMuted = true;
          updateUI();
        }
      }
    } else if (key === "f") {
      toggleFullscreen();
    }
  });

  window.FGCTV = {
    getState: () => ({
      poolSize: state.videos.length,
      playedCount: state.playedInCycle.size,
      currentVideo: state.currentVideo,
      isPlaying: state.isPlaying,
      isMuted: state.isMuted,
    }),
    simulateEnded: () => {
      const endedCode = window.YT ? window.YT.PlayerState.ENDED : 0;
      handleStateChange({ data: endedCode });
    },
  };

  const ytScript = document.createElement("script");
  ytScript.src = "https://www.youtube.com/iframe_api";
  document.head.appendChild(ytScript);

  showHudTemporarily(4000);
  loadPool();
})();
