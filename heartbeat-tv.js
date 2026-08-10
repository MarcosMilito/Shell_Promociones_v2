/*
  Heartbeat de la pantalla
  Compatible con navegadores de TV y ONN.

  Este archivo se carga después de pantalla-tv.js.
  Utiliza las variables globales ya existentes:
  SUPABASE_URL, SUPABASE_KEY, pantalla, promociones e indice.
*/

(function () {
  "use strict";

  var HEARTBEAT_VERSION = "tv-heartbeat-1.0.0";
  var HEARTBEAT_INTERVAL_MS = 30000;
  var WAIT_INTERVAL_MS = 1000;
  var MAX_WAIT_ATTEMPTS = 120;

  var heartbeatTimer = null;
  var waitAttempts = 0;
  var lastReportedError = null;

  function getGlobalValue(name) {
    try {
      return window[name];
    } catch (error) {
      return null;
    }
  }

  function getCurrentScreen() {
    return getGlobalValue("pantalla") || null;
  }

  function getCurrentPromotion() {
    var list = getGlobalValue("promociones");
    var currentIndex = Number(
      getGlobalValue("indice")
    );

    if (
      !list ||
      typeof list.length !== "number" ||
      list.length === 0
    ) {
      return null;
    }

    if (
      !isFinite(currentIndex) ||
      currentIndex < 0 ||
      currentIndex >= list.length
    ) {
      currentIndex = 0;
    }

    return list[currentIndex] || null;
  }

  function normalizeError(message) {
    if (!message) {
      return null;
    }

    return String(message).substring(0, 1000);
  }

  function sendHeartbeat(errorMessage) {
    var supabaseUrl =
      getGlobalValue("SUPABASE_URL");

    var supabaseKey =
      getGlobalValue("SUPABASE_KEY");

    var currentScreen =
      getCurrentScreen();

    if (
      !supabaseUrl ||
      !supabaseKey ||
      !currentScreen ||
      !currentScreen.codigo
    ) {
      return;
    }

    var currentPromotion =
      getCurrentPromotion();

    var normalizedError =
      normalizeError(errorMessage);

    var xhr =
      new XMLHttpRequest();

    xhr.open(
      "POST",
      supabaseUrl +
        "/rest/v1/rpc/registrar_heartbeat_pantalla",
      true
    );

    xhr.setRequestHeader(
      "apikey",
      supabaseKey
    );

    xhr.setRequestHeader(
      "Authorization",
      "Bearer " + supabaseKey
    );

    xhr.setRequestHeader(
      "Content-Type",
      "application/json"
    );

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) {
        return;
      }

      if (
        xhr.status >= 200 &&
        xhr.status < 300
      ) {
        lastReportedError =
          normalizedError;

        return;
      }

      /*
        No mostramos nada en pantalla para no
        interrumpir la reproducción.

        El Centro de Soporte marcará la TV como
        desconectada si deja de recibir señales.
      */

      if (
        window.console &&
        console.warn
      ) {
        console.warn(
          "No se pudo registrar el heartbeat:",
          xhr.status,
          xhr.responseText
        );
      }
    };

    xhr.onerror = function () {
      /*
        Si se corta Internet, NO hacemos nada
        visible en la TV.

        El reproductor puede seguir trabajando
        con el contenido offline.
      */

      if (
        window.console &&
        console.warn
      ) {
        console.warn(
          "Error de red al registrar el heartbeat."
        );
      }
    };

    xhr.send(
      JSON.stringify({
        p_codigo:
          currentScreen.codigo,

        p_promocion_id:
          currentPromotion &&
          currentPromotion.id
            ? currentPromotion.id
            : null,

        p_error:
          normalizedError,

        p_version:
          HEARTBEAT_VERSION,

        p_user_agent:
          navigator &&
          navigator.userAgent
            ? navigator.userAgent
            : ""
      })
    );
  }

  function sendHealthyHeartbeat() {
    /*
      Una señal normal limpia un error anterior.

      Si el mismo error vuelve a ocurrir,
      window.onerror lo informará nuevamente.
    */

    sendHeartbeat(null);
  }

  function startHeartbeat() {
    if (heartbeatTimer) {
      return;
    }

    /*
      Mandamos uno inmediatamente cuando la
      televisión termina de inicializarse.
    */

    sendHealthyHeartbeat();

    /*
      Después enviamos una señal cada 30 segundos.
    */

    heartbeatTimer =
      window.setInterval(
        sendHealthyHeartbeat,
        HEARTBEAT_INTERVAL_MS
      );
  }

  function waitForScreen() {
    var currentScreen =
      getCurrentScreen();

    if (
      currentScreen &&
      currentScreen.codigo
    ) {
      startHeartbeat();
      return;
    }

    waitAttempts++;

    if (
      waitAttempts <=
      MAX_WAIT_ATTEMPTS
    ) {
      window.setTimeout(
        waitForScreen,
        WAIT_INTERVAL_MS
      );
    }
  }

  function reportError(message) {
    var normalized =
      normalizeError(message);

    /*
      Evita informar exactamente el mismo
      error muchas veces seguidas.
    */

    if (
      normalized &&
      normalized ===
        lastReportedError
    ) {
      return;
    }

    sendHeartbeat(normalized);
  }

  /*
    Conservamos cualquier window.onerror
    que ya tuviera la aplicación.
  */

  var previousOnError =
    window.onerror;

  window.onerror = function (
    message,
    source,
    line,
    column,
    error
  ) {
    var details =
      message ||
      "Error de JavaScript";

    if (source) {
      details +=
        " · " +
        source;
    }

    if (line) {
      details +=
        ":" +
        line;
    }

    if (column) {
      details +=
        ":" +
        column;
    }

    reportError(details);

    if (
      typeof previousOnError ===
      "function"
    ) {
      return previousOnError.apply(
        this,
        arguments
      );
    }

    return false;
  };

  /*
    También registramos errores de Promises
    que no hayan sido capturados.
  */

  window.addEventListener(
    "unhandledrejection",
    function (event) {
      var reason =
        event &&
        event.reason;

      var message =
        reason &&
        reason.message
          ? reason.message
          : reason
          ? String(reason)
          : "Promise rechazada sin manejar";

      reportError(message);
    }
  );

  /*
    Cuando vuelve Internet intentamos enviar
    inmediatamente una señal.

    Esto ayuda a que el Centro de Soporte
    vuelva a marcar la TV como En línea
    sin esperar los 30 segundos completos.
  */

  window.addEventListener(
    "online",
    function () {
      sendHealthyHeartbeat();
    }
  );

  /*
    Cuando la página vuelve a estar visible,
    enviamos otra señal.
  */

  document.addEventListener(
    "visibilitychange",
    function () {
      if (
        !document.visibilityState ||
        document.visibilityState ===
          "visible"
      ) {
        sendHealthyHeartbeat();
      }
    }
  );

  /*
    Esperamos hasta que pantalla-tv.js
    haya identificado qué televisión es.
  */

  waitForScreen();
})();