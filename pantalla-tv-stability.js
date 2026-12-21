/*
  SHELL PROMOCIONES V2 - PROTECCIÓN DEL CARRUSEL EN ONN
  Versión 1.0 | 21/12/2026

  Complemento de pantalla-tv.js (script clásico, NO módulo).
  Debe cargarse DESPUÉS de pantalla-tv.js en pantalla.html.

  Objetivos:
  - Evitar esperas infinitas al descargar imágenes y videos.
  - Saltear temporalmente un archivo que no carga o no reproduce.
  - Continuar desde la siguiente promoción, sin importar el orden.
  - Mantener la promoción anterior visible hasta que la siguiente esté lista.
  - Avanzar cuando un video termina, se congela o no inicia.
  - Reducir la concurrencia de descargas para caché offline.

  No modifica la base de datos, los horarios, Supabase ni el compresor.
*/
(function (global) {
  "use strict";

  if (global.__shellCarruselEstableV1) return;
  global.__shellCarruselEstableV1 = true;

  var MAX_CARGA_MS = 16000;
  var MAX_INICIO_VIDEO_MS = 7000;
  var MAX_SIN_PROGRESO_MS = 10000;
  var PAUSA_ARCHIVO_FALLIDO_MS = 45000;
  var REINTENTO_SIN_DISPONIBLES_MS = 12000;
  var PAUSA_PREPARACION_MS = 3500;

  var archivosConError = {};
  var proximaPreparacionPermitida = 0;
  var precargaEnCurso = false;
  var ultimaFirmaLista = "";

  function registrarProblema(mensaje, error) {
    if (typeof global.registrar === "function") {
      global.registrar("[Carrusel estable] " + mensaje, error);
    }
  }

  function limpiarTimer(nombre) {
    if (global[nombre]) {
      clearTimeout(global[nombre]);
      global[nombre] = null;
    }
  }

  function obtenerArchivoEn(indiceObjetivo) {
    var item = global.promociones[indiceObjetivo];
    return item ? global.obtenerArchivo(item) : null;
  }

  function claveArchivo(indiceObjetivo) {
    var item = global.promociones[indiceObjetivo];
    var archivo = obtenerArchivoEn(indiceObjetivo);
    if (!item || !archivo) return "";
    return String(item.id) + "|" + String(archivo.url || "");
  }

  function estaTemporalmenteDescartado(indiceObjetivo) {
    var clave = claveArchivo(indiceObjetivo);
    return Boolean(clave && archivosConError[clave] > Date.now());
  }

  function recordarFallo(indiceObjetivo, error) {
    var clave = claveArchivo(indiceObjetivo);
    if (clave) {
      archivosConError[clave] = Date.now() + PAUSA_ARCHIVO_FALLIDO_MS;
    }
    registrarProblema("Se saltea temporalmente " + clave, error);
  }

  function archivoListo(elemento, tipo) {
    if (tipo === "imagen") return Boolean(elemento && elemento.complete && elemento.naturalWidth > 0);
    return Boolean(elemento && elemento.readyState >= 2);
  }

  function coincideGeneracion(generacionActual) {
    return generacionActual === global.generacionReproduccion;
  }

  // Evitar que múltiples videos de gran tamaño se descarguen al mismo tiempo.
  // La precarga offline es opcional; un fallo de cache nunca bloquea el carrusel.
  global.precargarPromocionesParaOffline = function (lista) {
    if (precargaEnCurso || !global.navegadorAdmiteCacheLocal()) return;
    precargaEnCurso = true;

    var urls = global.obtenerURLsActivas(lista);
    var posicion = 0;

    global.abrirCacheLocal().then(function (cache) {
      if (!cache) {
        precargaEnCurso = false;
        return;
      }

      function siguiente() {
        if (posicion >= urls.length) {
          precargaEnCurso = false;
          return;
        }

        var url = urls[posicion++];
        cache.match(url).then(function (guardado) {
          if (guardado) return null;
          return global.descargarArchivoParaCache(cache, url);
        }).catch(function (error) {
          registrarProblema("No se pudo precargar archivo offline.", error);
        }).then(function () {
          setTimeout(siguiente, 1000);
        });
      }
      siguiente();
    }).catch(function (error) {
      precargaEnCurso = false;
      registrarProblema("No se pudo abrir el caché offline.", error);
    });
  };

  var configurarVideoAnterior = global.configurarVideo;
  global.configurarVideo = function (video) {
    configurarVideoAnterior(video);

    // El video PREPARADO permanece pausado. Reproducimos únicamente el activo.
    video.autoplay = false;
    video.removeAttribute("autoplay");
    video.loop = global.promociones.length < 2;
    if (!video.loop) video.removeAttribute("loop");
    video.preload = "auto";
  };

  global.crearElementoParaIndice = function (
    indiceObjetivo,
    generacionActual,
    callback
  ) {
    indiceObjetivo = global.normalizarIndice(indiceObjetivo);
    var archivo = obtenerArchivoEn(indiceObjetivo);

    if (!archivo || !archivo.url || !archivo.tipo) {
      callback(new Error("Promoción sin archivo válido."), null);
      return;
    }

    var elemento = null;
    var finalizado = false;
    var timeout = setTimeout(function () {
      completar(new Error("El archivo excedió el tiempo de carga."));
    }, MAX_CARGA_MS);

    function completar(error) {
      if (finalizado) return;
      finalizado = true;
      clearTimeout(timeout);

      if (error) {
        global.detenerElemento(elemento);
        if (coincideGeneracion(generacionActual)) {
          recordarFallo(indiceObjetivo, error);
          callback(error, null);
        }
        return;
      }

      if (!coincideGeneracion(generacionActual)) {
        global.detenerElemento(elemento);
        return;
      }

      // Evita que callbacks atrasados del preload alteren la cola.
      if (elemento) {
        elemento.onload = null;
        elemento.oncanplay = null;
        elemento.onloadeddata = null;
        elemento.onerror = null;
      }

      callback(null, {
        elemento: elemento,
        tipo: archivo.tipo,
        indice: indiceObjetivo
      });
    }

    // En ONN se evita transformar videos online a Blob de gran tamaño:
    // el decodificador trabaja directamente desde la URL del archivo.
    var urlPromesa = (archivo.tipo === "video" && navigator.onLine !== false)
      ? Promise.resolve(archivo.url)
      : global.resolverURLLocal(archivo.url);

    urlPromesa.then(function (urlFinal) {
      if (finalizado || !coincideGeneracion(generacionActual)) {
        clearTimeout(timeout);
        finalizado = true;
        return;
      }

      if (archivo.tipo === "imagen") {
        elemento = document.createElement("img");
        global.aplicarEstiloBase(elemento);
        elemento.alt = "Promoción";
        elemento.onload = function () { completar(null); };
        elemento.onerror = function () {
          completar(new Error("El navegador no pudo cargar la imagen."));
        };
        global.slider.appendChild(elemento);
        elemento.src = urlFinal;
        if (archivoListo(elemento, "imagen")) completar(null);
        return;
      }

      if (archivo.tipo === "video") {
        elemento = document.createElement("video");
        global.configurarVideo(elemento);
        elemento.oncanplay = function () { completar(null); };
        elemento.onloadeddata = function () { completar(null); };
        elemento.onerror = function () {
          completar(new Error("El navegador no pudo cargar el video."));
        };
        global.slider.appendChild(elemento);
        elemento.src = urlFinal;
        try {
          elemento.load();
          if (archivoListo(elemento, "video")) completar(null);
        } catch (error) {
          completar(error);
        }
        return;
      }

      completar(new Error("Tipo de promoción desconocido."));
    }).catch(function (error) {
      completar(error);
    });
  };

  global.cargarPrimeraPromocionValida = function (
    indiceObjetivo,
    intentos,
    generacionActual
  ) {
    if (!coincideGeneracion(generacionActual)) return;
    if (!global.promociones || !global.promociones.length) return;

    if (intentos >= global.promociones.length) {
      // No dar por muerto el carrusel si TODOS los archivos fallaron.
      limpiarTimer("temporizadorReintento");
      global.temporizadorReintento = setTimeout(function () {
        global.temporizadorReintento = null;
        if (coincideGeneracion(generacionActual)) {
          global.cargarPrimeraPromocionValida(0, 0, generacionActual);
        }
      }, REINTENTO_SIN_DISPONIBLES_MS);
      return;
    }

    indiceObjetivo = global.normalizarIndice(indiceObjetivo);
    if (estaTemporalmenteDescartado(indiceObjetivo)) {
      global.cargarPrimeraPromocionValida(
        global.normalizarIndice(indiceObjetivo + 1),
        intentos + 1,
        generacionActual
      );
      return;
    }

    global.crearElementoParaIndice(
      indiceObjetivo,
      generacionActual,
      function (error, paquete) {
        if (!coincideGeneracion(generacionActual)) {
          if (paquete) global.detenerElemento(paquete.elemento);
          return;
        }
        if (error || !paquete) {
          global.cargarPrimeraPromocionValida(
            global.normalizarIndice(indiceObjetivo + 1),
            intentos + 1,
            generacionActual
          );
          return;
        }
        paquete.intentos = intentos;
        global.activarPaquete(paquete, generacionActual);
      }
    );
  };

  global.prepararSiguientePromocion = function () {
    if (
      !global.promociones ||
      global.promociones.length < 2 ||
      !global.elementoActivo ||
      global.elementoPreparado ||
      global.preparacionEnCurso ||
      Date.now() < proximaPreparacionPermitida
    ) return;

    global.prepararPromocionValida(
      global.normalizarIndice(global.indice + 1),
      0,
      global.generacionReproduccion
    );
  };

  global.prepararPromocionValida = function (
    indiceObjetivo,
    intentos,
    generacionActual
  ) {
    if (!coincideGeneracion(generacionActual)) return;
    if (intentos >= global.promociones.length - 1) {
      global.preparacionEnCurso = null;
      proximaPreparacionPermitida = Date.now() + PAUSA_PREPARACION_MS;
      return;
    }

    indiceObjetivo = global.normalizarIndice(indiceObjetivo);
    if (
      indiceObjetivo === global.indice ||
      estaTemporalmenteDescartado(indiceObjetivo)
    ) {
      global.prepararPromocionValida(
        global.normalizarIndice(indiceObjetivo + 1),
        intentos + 1,
        generacionActual
      );
      return;
    }

    global.detenerElemento(global.elementoPreparado);
    global.elementoPreparado = null;
    global.tipoPreparado = "";
    global.indicePreparado = -1;

    var token = {};
    global.preparacionEnCurso = token;

    global.crearElementoParaIndice(
      indiceObjetivo,
      generacionActual,
      function (error, paquete) {
        if (
          !coincideGeneracion(generacionActual) ||
          global.preparacionEnCurso !== token
        ) {
          if (paquete) global.detenerElemento(paquete.elemento);
          return;
        }
        if (error || !paquete) {
          global.prepararPromocionValida(
            global.normalizarIndice(indiceObjetivo + 1),
            intentos + 1,
            generacionActual
          );
          return;
        }

        global.preparacionEnCurso = null;
        global.elementoPreparado = paquete.elemento;
        global.tipoPreparado = paquete.tipo;
        global.indicePreparado = paquete.indice;
      }
    );
  };

  global.activarPaquete = function (paquete, generacionActual) {
    if (!paquete || !coincideGeneracion(generacionActual)) {
      if (paquete) global.detenerElemento(paquete.elemento);
      return;
    }

    var siguiente = paquete.elemento;
    var tipoSiguiente = paquete.tipo;
    var indiceSiguiente = paquete.indice;
    var anterior = global.elementoActivo;
    var completado = false;
    global.cambioEnCurso = true;

    function soltarControlDeCarga() {
      clearTimeout(global.temporizadorInicioVideo);
      global.temporizadorInicioVideo = null;
      siguiente.onplaying = null;
    }

    function activar() {
      if (completado || !coincideGeneracion(generacionActual)) return;
      completado = true;
      soltarControlDeCarga();

      global.revelarElemento(siguiente);
      if (anterior && anterior !== siguiente) global.ocultarElemento(anterior);

      global.elementoActivo = siguiente;
      global.tipoActivo = tipoSiguiente;
      global.indice = indiceSiguiente;

      if (global.elementoPreparado === siguiente) {
        global.elementoPreparado = null;
        global.tipoPreparado = "";
        global.indicePreparado = -1;
      }
      global.cambioEnCurso = false;

      setTimeout(function () {
        if (anterior && anterior !== siguiente) {
          global.detenerElemento(anterior);
        }
        if (global.elementoActivo === siguiente) {
          siguiente.style.zIndex = "2";
          global.iniciarCicloDePromocionActual();
        }
      }, 80);
    }

    function falla(error) {
      if (completado || !coincideGeneracion(generacionActual)) return;
      completado = true;
      soltarControlDeCarga();
      global.cambioEnCurso = false;
      global.detenerElemento(siguiente);
      recordarFallo(indiceSiguiente, error);

      if (global.elementoPreparado === siguiente) {
        global.elementoPreparado = null;
        global.tipoPreparado = "";
        global.indicePreparado = -1;
      }

      if (!anterior) {
        global.cargarPrimeraPromocionValida(
          global.normalizarIndice(indiceSiguiente + 1),
          (paquete.intentos || 0) + 1,
          generacionActual
        );
        return;
      }

      // El elemento anterior permanece visible aunque el nuevo video falle.
      global.prepararSiguientePromocion();
      limpiarTimer("temporizadorReintento");
      global.temporizadorReintento = setTimeout(function () {
        global.temporizadorReintento = null;
        global.solicitarCambio();
      }, 850);
    }

    if (tipoSiguiente === "video") {
      var video = siguiente;
      video.onplaying = activar;
      global.temporizadorInicioVideo = setTimeout(function () {
        falla(new Error("El video no pudo comenzar a reproducirse."));
      }, MAX_INICIO_VIDEO_MS);

      try {
        video.currentTime = 0;
      } catch (error) {
        // El dispositivo puede no permitir seek hasta cargar metadatos.
      }

      try {
        var intento = video.play();
        if (intento && typeof intento.then === "function") {
          intento.then(function () {
            if (!video.paused && video.readyState >= 2) activar();
          }).catch(falla);
        } else {
          setTimeout(function () {
            if (!video.paused && video.readyState >= 2) activar();
          }, 400);
        }
      } catch (error) {
        falla(error);
      }
      return;
    }

    activar();
  };

  global.iniciarCicloDePromocionActual = function () {
    global.limpiarTemporizadores();
    global.prepararSiguientePromocion();

    if (global.tipoActivo === "imagen") {
      var segundos = Number(global.pantalla.duracion_imagen) || 7;
      global.temporizadorImagen = setTimeout(
        global.solicitarCambio,
        Math.max(3, segundos) * 1000
      );
      return;
    }
    if (global.tipoActivo !== "video" || !global.elementoActivo) return;

    var video = global.elementoActivo;
    var marcaUltimoProgreso = Date.now();
    var ultimoSegundo = Number(video.currentTime) || 0;
    var duracion = Number(video.duration);
    var inicio = Date.now();

    function reproducirOtraVez() {
      if (global.elementoActivo !== video || global.cambioEnCurso) return;
      try {
        video.currentTime = 0;
        var promesa = video.play();
        if (promesa && typeof promesa.catch === "function") {
          promesa.catch(function (error) {
            registrarProblema("No se pudo reiniciar el video.", error);
          });
        }
      } catch (error) {
        registrarProblema("No se pudo repetir el video.", error);
      }
    }

    video.loop = global.promociones.length < 2;
    video.onended = function () {
      if (global.elementoActivo !== video) return;
      if (global.promociones.length > 1) {
        global.solicitarCambio();
        // Si todavía no terminó el precargado, evitar pantalla con botón Play.
        if (global.elementoActivo === video && !global.cambioEnCurso) {
          reproducirOtraVez();
        }
      } else {
        reproducirOtraVez();
      }
    };
    video.onerror = function () {
      recordarFallo(global.indice, new Error("Error de reproducción de video."));
      global.solicitarCambio();
    };

    global.intervaloVideo = setInterval(function () {
      if (
        global.cambioEnCurso ||
        global.elementoActivo !== video ||
        global.tipoActivo !== "video"
      ) return;

      var ahora = Date.now();
      var tiempo = Number(video.currentTime);

      if (isFinite(tiempo) && tiempo > ultimoSegundo + 0.04) {
        ultimoSegundo = tiempo;
        marcaUltimoProgreso = ahora;
      } else if (isFinite(tiempo) && tiempo < ultimoSegundo - 0.5) {
        // El video volvió al principio: es un loop legítimo, no un bloqueo.
        ultimoSegundo = tiempo;
        marcaUltimoProgreso = ahora;
      }

      if (global.promociones.length < 2) {
        if (ahora - marcaUltimoProgreso > MAX_SIN_PROGRESO_MS) {
          marcaUltimoProgreso = ahora;
          reproducirOtraVez();
        }
        return;
      }

      if (
        video.ended ||
        (isFinite(duracion) && duracion > 0 &&
         isFinite(tiempo) && duracion - tiempo < 0.34)
      ) {
        global.solicitarCambio();
        return;
      }

      if (ahora - marcaUltimoProgreso > MAX_SIN_PROGRESO_MS) {
        recordarFallo(global.indice, new Error("Video congelado."));
        global.solicitarCambio();
      } else if (
        isFinite(duracion) && duracion > 0 &&
        ahora - inicio > duracion * 1000 + 7000
      ) {
        global.solicitarCambio();
      }
    }, 250);
  };

  global.solicitarCambio = function () {
    if (
      global.cambioEnCurso ||
      !global.elementoActivo ||
      !global.promociones ||
      global.promociones.length < 2
    ) return;

    if (!global.elementoPreparado) {
      if (!global.preparacionEnCurso) global.prepararSiguientePromocion();
      if (!global.temporizadorReintento) {
        global.temporizadorReintento = setTimeout(function () {
          global.temporizadorReintento = null;
          global.solicitarCambio();
        }, 800);
      }
      return;
    }

    limpiarTimer("temporizadorReintento");
    global.activarPaquete({
      elemento: global.elementoPreparado,
      tipo: global.tipoPreparado,
      indice: global.indicePreparado
    }, global.generacionReproduccion);
  };

  // Cuando la lista cambia, el reproductor principal reinicia la cola.
  // Evitamos mantener descartes de una programación antigua.
  var reiniciarCarruselAnterior = global.reiniciarCarruselSinPantallaNegra;
  global.reiniciarCarruselSinPantallaNegra = function () {
    var nuevaFirma = global.firmaActual || "";
    if (ultimaFirmaLista !== nuevaFirma) {
      archivosConError = {};
      proximaPreparacionPermitida = 0;
      ultimaFirmaLista = nuevaFirma;
    }
    reiniciarCarruselAnterior();
  };

})(window);
