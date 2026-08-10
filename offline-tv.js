/*
  SHELL PROMOCIONES V2
  Capa de continuidad offline para televisiones.

  Objetivos:
  - Mantener la playlist actual si Supabase deja de responder.
  - Guardar las respuestas de configuración/playlist como respaldo local.
  - Registrar el Service Worker que permite volver a abrir /tv/:codigo sin Internet.
  - Resincronizar automáticamente cuando vuelve la conexión.

  Este archivo se carga DESPUÉS de pantalla-tv.js.
*/

(function () {
  "use strict";

  var OFFLINE_VERSION = "shell-offline-1.0.0";
  var STORAGE_PREFIX = "shell-tv-offline-api-v1:";
  var MAX_WAIT_ATTEMPTS = 120;
  var WAIT_INTERVAL_MS = 500;

  var waitAttempts = 0;
  var requestWrapped = false;
  var syncTimer = null;

  function debugActivo() {
    return (
      window.location.search.indexOf("debug=1") !== -1
    );
  }

  function registrar(mensaje, dato) {
    if (!debugActivo()) return;

    if (typeof dato !== "undefined") {
      console.log("[Offline TV]", mensaje, dato);
    } else {
      console.log("[Offline TV]", mensaje);
    }
  }

  function claveParaEndpoint(endpoint) {
    return (
      STORAGE_PREFIX +
      encodeURIComponent(String(endpoint || ""))
    );
  }

  function guardarRespuesta(endpoint, data) {
    if (!endpoint || !data) return;

    try {
      localStorage.setItem(
        claveParaEndpoint(endpoint),
        JSON.stringify({
          version: OFFLINE_VERSION,
          savedAt: Date.now(),
          data: data
        })
      );
    } catch (error) {
      registrar(
        "No se pudo guardar el respaldo local de la respuesta.",
        error
      );
    }
  }

  function leerRespuesta(endpoint) {
    try {
      var raw = localStorage.getItem(
        claveParaEndpoint(endpoint)
      );

      if (!raw) return null;

      var parsed = JSON.parse(raw);

      if (!parsed || !parsed.data) {
        return null;
      }

      return parsed;
    } catch (error) {
      registrar(
        "No se pudo leer el respaldo local.",
        error
      );

      return null;
    }
  }

  function emitirEstado(estado, detalle) {
    try {
      window.dispatchEvent(
        new CustomEvent(
          "shell-tv-network-state",
          {
            detail: {
              state: estado,
              detail: detalle || null,
              at: Date.now()
            }
          }
        )
      );
    } catch (error) {
      /* Navegadores antiguos pueden no admitir CustomEvent. */
    }
  }

  function envolverRequestSupabase() {
    if (requestWrapped) {
      return true;
    }

    if (
      typeof window.requestSupabase !== "function"
    ) {
      return false;
    }

    var original =
      window.requestSupabase;

    if (original.__shellOfflineWrapped) {
      requestWrapped = true;
      return true;
    }

    function requestSupabaseOffline(
      endpoint,
      callback
    ) {
      original(
        endpoint,
        function (error, data) {
          if (!error && data) {
            guardarRespuesta(
              endpoint,
              data
            );

            emitirEstado(
              "online",
              "Respuesta recibida desde Supabase."
            );

            callback(
              null,
              data
            );

            return;
          }

          var respaldo =
            leerRespuesta(endpoint);

          if (
            respaldo &&
            respaldo.data
          ) {
            registrar(
              "Sin conexión. Se reutiliza información guardada.",
              endpoint
            );

            emitirEstado(
              "offline",
              "Se está utilizando la última información sincronizada."
            );

            callback(
              null,
              respaldo.data
            );

            return;
          }

          emitirEstado(
            "offline-no-cache",
            "No existe todavía un respaldo local para esta consulta."
          );

          callback(
            error,
            data
          );
        }
      );
    }

    requestSupabaseOffline
      .__shellOfflineWrapped = true;

    requestSupabaseOffline
      .__shellOfflineOriginal = original;

    window.requestSupabase =
      requestSupabaseOffline;

    requestWrapped = true;

    registrar(
      "Respaldo automático de consultas activado."
    );

    return true;
  }

  function construirEndpointPantallaActual() {
    var screen =
      window.pantalla || null;

    var codigo =
      window.codigoPantalla || "";

    if (
      !screen ||
      !screen.codigo ||
      !codigo
    ) {
      return null;
    }

    return (
      "pantallas" +
      "?select=id,nombre,codigo,orientacion,duracion_imagen,estacion_id" +
      "&codigo=eq." +
      encodeURIComponent(codigo) +
      "&activo=eq.true" +
      "&limit=1"
    );
  }

  function calentarMetadataOffline() {
    if (
      typeof window.requestSupabase !== "function"
    ) {
      return;
    }

    var endpointPantalla =
      construirEndpointPantallaActual();

    if (endpointPantalla) {
      window.requestSupabase(
        endpointPantalla,
        function () {
          /* Solo aseguramos que quede guardado. */
        }
      );
    }

    /*
      Fuerza una sincronización adicional de la playlist
      para que el respaldo local y el Service Worker
      tengan la versión más reciente.
    */

    if (
      typeof window.cargarPromociones === "function" &&
      window.pantalla
    ) {
      try {
        window.cargarPromociones();
      } catch (error) {
        registrar(
          "No se pudo forzar la sincronización inicial.",
          error
        );
      }
    }
  }

  function programarCalentamiento() {
    clearTimeout(syncTimer);

    syncTimer = setTimeout(
      calentarMetadataOffline,
      1200
    );
  }

  function esperarReproductor() {
    if (envolverRequestSupabase()) {
      programarCalentamiento();
      return;
    }

    waitAttempts++;

    if (
      waitAttempts <=
      MAX_WAIT_ATTEMPTS
    ) {
      setTimeout(
        esperarReproductor,
        WAIT_INTERVAL_MS
      );
    }
  }

  function registrarServiceWorker() {
    if (
      !("serviceWorker" in navigator)
    ) {
      registrar(
        "Este navegador no admite Service Worker."
      );

      return;
    }

    navigator.serviceWorker
      .register(
        "/sw-tv.js?v=1",
        {
          scope: "/"
        }
      )
      .then(function (registration) {
        registrar(
          "Service Worker registrado.",
          registration.scope
        );

        return navigator.serviceWorker.ready;
      })
      .then(function () {
        registrar(
          "Service Worker listo para modo offline."
        );

        /*
          Una vez listo, repetimos las consultas importantes
          para que también queden guardadas por el Service Worker.
        */

        programarCalentamiento();
      })
      .catch(function (error) {
        registrar(
          "No se pudo registrar el Service Worker.",
          error
        );
      });
  }

  function resincronizarAlVolverInternet() {
    emitirEstado(
      "online",
      "La conexión volvió."
    );

    registrar(
      "Internet disponible. Resincronizando promociones."
    );

    if (
      typeof window.cargarPromociones === "function" &&
      window.pantalla
    ) {
      try {
        window.cargarPromociones();
      } catch (error) {
        registrar(
          "Falló la resincronización.",
          error
        );
      }
    }

    programarCalentamiento();
  }

  function informarSinInternet() {
    emitirEstado(
      "offline",
      "La televisión continúa con la última playlist guardada."
    );

    registrar(
      "Internet desconectado. Se mantiene el contenido local."
    );
  }

  window.addEventListener(
    "online",
    resincronizarAlVolverInternet
  );

  window.addEventListener(
    "offline",
    informarSinInternet
  );

  registrarServiceWorker();
  esperarReproductor();

  if (navigator.onLine === false) {
    informarSinInternet();
  }
})();
