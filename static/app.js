(() => {
  "use strict";

  const MAX_CONSECUTIVE_ERRORS = 5;
  const ERROR_RETRY_DELAY_MS = 2000;
  const MIN_PLAY_BEFORE_END_MS = 3000;

  const state = {
    videos: [],
    playedInCycle: new Set(),
    unembeddableIds: new Set(),
    currentVideo: null,
    player: null,
    ytApiReady: false,
    playerReady: false,
    isPlaying: false,
    isMuted: false,
    hasPlayedCurrent: false,
    loadedAt: 0,
    consecutiveErrors: 0,
    errorTimer: null,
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

  function setCurrentVideoMeta(video) {
    state.currentVideo = video;
    state.playedInCycle.add(video.id);
    state.hasPlayedCurrent = false;
    state.loadedAt = Date.now();

    els.nowPlayingLink.textContent = video.title;
    els.nowPlayingLink.title = video.title;
    els.nowPlayingLink.href = video.url;
  }

  function unmutePlayer() {
    if (!state.player || typeof state.player.unMute !== "function") return;
    state.player.unMute();
    state.isMuted = false;
    els.unmutePill.classList.add("hidden");
    updateUI();
  }

  function playNext({ userInitiated = false } = {}) {
    if (state.errorTimer) {
      clearTimeout(state.errorTimer);
      state.errorTimer = null;
    }
    if (!state.playerReady || state.videos.length === 0) return;

    if (userInitiated) {
      state.consecutiveErrors = 0;
      if (state.isMuted && !els.unmutePill.classList.contains("hidden")) {
        unmutePlayer();
      }
    }

    const next = pickNextVideo();
    if (!next) {
      setOverlay(true, "No playable videos found.", false);
      return;
    }

    setCurrentVideoMeta(next);
    setOverlay(false);
    state.player.loadVideoById(next.id);
    updateUI();
    showHudTemporarily(3500);
  }

  function handleStateChange(event) {
    const YTState = window.YT ? window.YT.PlayerState : null;
    if (!YTState) return;

    if (event.data === YTState.PLAYING) {
      state.isPlaying = true;
      state.hasPlayedCurrent = true;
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
      // Guard against spurious ENDED events fired immediately on TV/WebView load
      const elapsed = Date.now() - state.loadedAt;
      if (state.hasPlayedCurrent || elapsed >= MIN_PLAY_BEFORE_END_MS) {
        playNext({ userInitiated: false });
      }
    }
  }

  function handleError(event) {
    const code = event && typeof event.data !== "undefined" ? event.data : "unknown";
    if (state.currentVideo) {
      state.unembeddableIds.add(state.currentVideo.id);
    }
    state.consecutiveErrors += 1;

    if (
      state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS ||
      state.unembeddableIds.size >= state.videos.length
    ) {
      setOverlay(
        true,
        `YouTube playback error (code ${code}). Press Next to retry.`,
        false
      );
      showHudTemporarily(10000);
      return;
    }

    els.nowPlayingLink.textContent = `Skipping unplayable video (YT error ${code})…`;
    showHudTemporarily(3500);
    if (state.errorTimer) clearTimeout(state.errorTimer);
    state.errorTimer = setTimeout(() => {
      state.errorTimer = null;
      playNext({ userInitiated: false });
    }, ERROR_RETRY_DELAY_MS);
  }

  function initPlayerIfReady() {
    if (state.player || !state.ytApiReady || state.videos.length === 0) return;

    const first = pickNextVideo();
    if (!first) {
      setOverlay(true, "No playable videos found.", false);
      return;
    }

    setCurrentVideoMeta(first);
    state.player = new window.YT.Player("yt-player", {
      width: "100%",
      height: "100%",
      videoId: first.id,
      playerVars: {
        autoplay: 1,
        mute: 1,
        controls: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        origin: window.location.origin,
      },
      events: {
        onReady: (e) => {
          state.playerReady = true;
          state.isMuted = true;
          els.unmutePill.classList.remove("hidden");
          setOverlay(false);
          e.target.mute();
          e.target.playVideo();
          updateUI();
        },
        onStateChange: handleStateChange,
        onError: handleError,
      },
    });
  }

  window.onYouTubeIframeAPIReady = () => {
    state.ytApiReady = true;
    initPlayerIfReady();
  };

  async function loadPool() {
    try {
      const resp = await fetch("/api/videos");
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      state.videos = data.videos || [];
      updateUI();
      initPlayerIfReady();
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

  // Only reveal the floating HUD when hovering the bottom edge (not anywhere else on screen)
  els.hudTrigger.addEventListener("mouseenter", () => showHudTemporarily(3500));
  els.hud.addEventListener("mouseenter", () => showHudTemporarily(3500));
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
      state.hasPlayedCurrent = true;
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
