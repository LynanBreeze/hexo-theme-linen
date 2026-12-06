"use strict";

(function () {
  var configEl = document.getElementById("linen-giscus-config");
  var container = document.getElementById("giscus-container");
  if (!configEl || !container) return;

  var config = null;
  try {
    config = JSON.parse(configEl.textContent || "{}");
  } catch (error) {
    return;
  }

  if (!config.repo || !config.repoId || !config.categoryId) {
    return;
  }

  var GISCUS_ORIGIN = "https://giscus.app";
  // Giscus renders its own ~84px "Loading comments..." spinner before GraphQL
  // resolves and the real comment box (>= 200px) renders. Wait for the real
  // widget height so users never see two consecutive loading indicators.
  var MIN_READY_HEIGHT = 180;
  var IFRAME_LOAD_FALLBACK_MS = 8000;
  var LOAD_TIMEOUT_MS = 12000;
  var loaded = false;
  var ready = false;
  var frameObserver = null;
  var fallbackTimer = null;
  var loadTimeoutTimer = null;

  function getEffectiveColorScheme() {
    var explicit = document.documentElement.getAttribute("data-theme");
    if (explicit === "dark" || explicit === "light") {
      return explicit;
    }
    return typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function resolveLinenThemeCss(scheme) {
    var relPath =
      scheme === "dark" ? config.linenDarkCss : config.linenLightCss;
    var fallback = scheme === "dark" ? "dark_dimmed" : "light";
    if (!relPath) return fallback;
    if (/^https:\/\//i.test(relPath)) return relPath;
    // Giscus fetches custom CSS from https://giscus.app; browsers block http://
    // stylesheets as mixed content, so fall back cleanly on local HTTP servers.
    if (
      typeof window !== "undefined" &&
      window.location &&
      window.location.protocol === "https:"
    ) {
      try {
        return new URL(relPath, window.location.href).href;
      } catch (error) {
        return fallback;
      }
    }
    return fallback;
  }

  function resolveGiscusTheme(scheme) {
    var explicit = config.theme;
    if (
      explicit &&
      explicit !== "auto" &&
      explicit !== "preferred_color_scheme" &&
      explicit !== "linen"
    ) {
      return explicit;
    }
    var target =
      explicit === "linen"
        ? "linen"
        : scheme === "dark"
          ? config.darkTheme || "linen"
          : config.lightTheme || "linen";
    if (target === "linen") {
      return resolveLinenThemeCss(scheme);
    }
    return target;
  }

  function normalizeLang(rawLang) {
    var value = String(rawLang || "en").trim();
    if (/^zh[-_]?cn$/i.test(value) || value.toLowerCase() === "zh") return "zh-CN";
    if (/^zh[-_]?(tw|hk|hant)$/i.test(value)) return "zh-TW";
    return value || "en";
  }

  function markReady() {
    if (ready) return;
    ready = true;
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (loadTimeoutTimer) {
      clearTimeout(loadTimeoutTimer);
      loadTimeoutTimer = null;
    }
    if (frameObserver) {
      frameObserver.disconnect();
      frameObserver = null;
    }
    if (container.classList) {
      container.classList.remove("is-loading", "is-error");
      container.classList.add("is-loaded");
    }
  }

  function markError() {
    if (ready) return;
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (loadTimeoutTimer) {
      clearTimeout(loadTimeoutTimer);
      loadTimeoutTimer = null;
    }
    if (frameObserver) {
      frameObserver.disconnect();
      frameObserver = null;
    }
    if (container.classList) {
      container.classList.remove("is-loading");
      container.classList.add("is-error");
    }
    var textEl =
      typeof container.querySelector === "function"
        ? container.querySelector(".giscus-loading-text")
        : null;
    if (textEl && config.errorText) {
      textEl.textContent = config.errorText;
    }
  }

  function syncGiscusTheme(scheme) {
    var iframe = container.querySelector("iframe.giscus-frame");
    if (!iframe || !iframe.contentWindow) return;
    iframe.contentWindow.postMessage(
      {
        giscus: {
          setConfig: {
            theme: resolveGiscusTheme(scheme || getEffectiveColorScheme()),
          },
        },
      },
      GISCUS_ORIGIN,
    );
  }

  function bindIframeLoad(iframe) {
    if (!iframe || iframe.__linenLoadBound) return;
    iframe.__linenLoadBound = true;
    if (typeof iframe.addEventListener === "function") {
      iframe.addEventListener("load", function () {
        if (!ready && !fallbackTimer) {
          fallbackTimer = setTimeout(markReady, IFRAME_LOAD_FALLBACK_MS);
        }
      });
    }
  }

  function watchGiscusFrame() {
    var existing =
      typeof container.querySelector === "function"
        ? container.querySelector("iframe.giscus-frame")
        : null;
    if (existing) {
      bindIframeLoad(existing);
      return;
    }
    if (typeof MutationObserver !== "function") return;
    frameObserver = new MutationObserver(function () {
      var iframe = container.querySelector("iframe.giscus-frame");
      if (iframe) {
        bindIframeLoad(iframe);
        if (frameObserver) {
          frameObserver.disconnect();
          frameObserver = null;
        }
      }
    });
    frameObserver.observe(container, { childList: true, subtree: true });
  }

  function loadGiscus() {
    if (loaded) return;
    loaded = true;

    watchGiscusFrame();

    var script = document.createElement("script");
    script.src = GISCUS_ORIGIN + "/client.js";
    script.async = true;
    script.crossOrigin = "anonymous";

    script.setAttribute("data-repo", config.repo);
    script.setAttribute("data-repo-id", config.repoId);
    if (config.category) {
      script.setAttribute("data-category", config.category);
    }
    script.setAttribute("data-category-id", config.categoryId);
    script.setAttribute("data-mapping", config.mapping || "pathname");
    if (config.term) {
      script.setAttribute("data-term", config.term);
    }
    script.setAttribute("data-strict", String(config.strict ?? "0"));
    script.setAttribute(
      "data-reactions-enabled",
      String(config.reactionsEnabled ?? "1"),
    );
    script.setAttribute("data-emit-metadata", String(config.emitMetadata ?? "0"));
    script.setAttribute("data-input-position", config.inputPosition || "top");
    script.setAttribute(
      "data-theme",
      resolveGiscusTheme(getEffectiveColorScheme()),
    );
    script.setAttribute("data-lang", normalizeLang(config.lang));

    script.onerror = markError;

    if (typeof setTimeout === "function") {
      loadTimeoutTimer = setTimeout(function () {
        if (!ready) {
          markError();
        }
      }, LOAD_TIMEOUT_MS);
    }

    container.appendChild(script);
  }

  window.loadGiscus = loadGiscus;

  window.addEventListener("message", function (event) {
    if (event.origin !== GISCUS_ORIGIN) return;
    if (!event.data || typeof event.data !== "object" || !event.data.giscus) {
      return;
    }
    var payload = event.data.giscus;
    if (
      typeof payload.resizeHeight === "number" &&
      payload.resizeHeight >= MIN_READY_HEIGHT
    ) {
      markReady();
      return;
    }
    if (
      typeof payload.error === "string" &&
      !payload.error.includes("Discussion not found")
    ) {
      markReady();
    }
  });

  window.addEventListener("linen:themechange", function (e) {
    syncGiscusTheme(e && e.detail && e.detail.theme);
  });

  function isDesktopViewport() {
    if (typeof window.matchMedia === "function") {
      return window.matchMedia("(min-width: 768px)").matches;
    }
    var viewportWidth =
      window.innerWidth ||
      (document.documentElement && document.documentElement.clientWidth) ||
      0;
    return viewportWidth >= 768;
  }

  function initObserver() {
    if (typeof IntersectionObserver !== "function") {
      loadGiscus();
      return;
    }
    var onScroll = null;
    var rootMargin = isDesktopViewport() ? "600px 0px" : "400px 0px";
    var observer = new IntersectionObserver(
      function (entries, obs) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            loadGiscus();
            obs.disconnect();
            if (onScroll && typeof window.removeEventListener === "function") {
              window.removeEventListener("scroll", onScroll);
            }
            return;
          }
        }
      },
      { rootMargin: rootMargin },
    );

    var initiator = document.getElementById("gitalk-initiator");
    if (initiator) {
      observer.observe(initiator);
    }
    observer.observe(container);

    // Also load once the reader has scrolled far enough into the article:
    // desktop >= 768px: 0.6 viewports (capped at 500px); mobile: 0.9 viewports.
    // loadGiscus() is guarded by `loaded`, so this can never double-load.
    onScroll = function () {
      var viewportHeight =
        window.innerHeight || document.documentElement.clientHeight || 0;
      var scrollY =
        window.scrollY ||
        window.pageYOffset ||
        (document.documentElement && document.documentElement.scrollTop) ||
        0;
      var threshold = isDesktopViewport()
        ? Math.min(viewportHeight * 0.6, 500)
        : viewportHeight * 0.9;
      if (viewportHeight > 0 && scrollY > threshold) {
        loadGiscus();
        if (typeof window.removeEventListener === "function") {
          window.removeEventListener("scroll", onScroll);
        }
        observer.disconnect();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    // The page may already be past the threshold on load (restored scroll, anchor).
    onScroll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initObserver);
  } else {
    initObserver();
  }
})();
