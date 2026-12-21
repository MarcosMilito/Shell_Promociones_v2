import { FFmpeg } from "./vendor/ffmpeg/wrapper/index.js";

/*
  SHELL PROMOCIONES V2

  Conversión automática de videos para ONN.

  FUNCIONALIDADES:

  - Analiza todos los videos MP4.
  - Detecta videos de alta resolución.
  - Convierte videos 4K aunque pesen menos de 44 MB.
  - Comprime videos superiores a 44 MiB.
  - Genera archivos MP4 compatibles con ONN.
  - Resolución máxima de salida: 1280 × 720.
  - Velocidad de reproducción: 30 FPS.
  - Códec: H.264 Baseline Level 3.1.
  - Audio: AAC.
  - Mantiene el límite de almacenamiento de Supabase.
*/

const MIB = 1024 * 1024;

export const UMBRAL_COMPRESION_BYTES = 44 * MIB;
export const LIMITE_SEGURO_BYTES = 48 * MIB;
export const OBJETIVO_SALIDA_BYTES = 44 * MIB;
export const LIMITE_ENTRADA_WASM_BYTES = 2 * 1024 * MIB;

const AUDIO_KBPS = 96;
const MAX_LADO_PIXELES = 1280;

const CORE_URL = new URL(
  "./vendor/ffmpeg/core/ffmpeg-core.js",
  import.meta.url
).href;

const WASM_URL = new URL(
  "./vendor/ffmpeg/core/ffmpeg-core.wasm",
  import.meta.url
).href;

let ffmpeg = null;
let promesaCarga = null;
let callbackEstadoActual = null;


// =====================================================
// NOTIFICACIONES
// =====================================================

function notificar(etapa, mensaje, porcentaje = null) {

  if (typeof callbackEstadoActual !== "function") {
    return;
  }

  callbackEstadoActual({
    etapa,
    mensaje,
    porcentaje
  });
}


function limitarPorcentaje(valor) {

  if (!Number.isFinite(valor)) {
    return 0;
  }

  return Math.max(
    0,
    Math.min(100, Math.round(valor))
  );
}


// =====================================================
// MOTOR FFMPEG
// =====================================================

async function obtenerMotorFFmpeg() {

  if (!ffmpeg) {

    ffmpeg = new FFmpeg();

    ffmpeg.on("progress", function ({ progress }) {

      const porcentaje =
        12 + limitarPorcentaje(progress * 76);

      notificar(
        "comprimiendo",
        `Comprimiendo video… ${porcentaje}%`,
        porcentaje
      );

    });

    ffmpeg.on("log", function ({ message }) {

      console.debug(
        "[Compresor de video]",
        message
      );

    });

  }

  if (ffmpeg.loaded) {
    return ffmpeg;
  }

  if (!promesaCarga) {

    notificar(
      "cargando-motor",
      "Preparando el compresor de video…",
      3
    );

    promesaCarga = ffmpeg.load({

      coreURL: CORE_URL,
      wasmURL: WASM_URL

    }).then(function () {

      notificar(
        "motor-listo",
        "Compresor listo. Analizando video…",
        8
      );

      return ffmpeg;

    }).catch(function () {

      promesaCarga = null;

      throw new Error(
        "No se pudo iniciar el compresor de video. " +
        "Revisá que la carpeta vendor/ffmpeg esté publicada."
      );

    });

  }

  return promesaCarga;

}


// =====================================================
// ANALIZAR METADATOS DEL VIDEO
// =====================================================

function leerMetadatosVideo(file) {

  return new Promise(function (resolve, reject) {

    const video = document.createElement("video");

    const objectURL = URL.createObjectURL(file);

    function limpiar() {

      video.removeAttribute("src");

      try {
        video.load();
      } catch (error) {
        // Limpieza opcional.
      }

      URL.revokeObjectURL(objectURL);

    }

    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;

    video.onloadedmetadata = function () {

      const duracion = Number(video.duration);

      const ancho = Number(video.videoWidth);

      const alto = Number(video.videoHeight);

      limpiar();

      if (
        !Number.isFinite(duracion) ||
        duracion <= 0
      ) {

        reject(
          new Error(
            "No se pudo determinar la duración del video."
          )
        );

        return;
      }

      resolve({
        duracion,
        ancho,
        alto
      });

    };

    video.onerror = function () {

      limpiar();

      reject(
        new Error(
          "El navegador no pudo analizar el video seleccionado."
        )
      );

    };

    video.src = objectURL;

  });

}


// =====================================================
// DIMENSIONES DEL VIDEO
// =====================================================

function numeroPar(valor) {

  const entero = Math.max(2, Math.round(valor));

  return entero % 2 === 0
    ? entero
    : entero - 1;

}


function calcularDimensiones(ancho, alto) {

  if (
    !Number.isFinite(ancho) ||
    !Number.isFinite(alto) ||
    ancho <= 0 ||
    alto <= 0
  ) {
    return null;
  }

  const ladoMayor = Math.max(ancho, alto);

  if (ladoMayor <= MAX_LADO_PIXELES) {
    return null;
  }

  const factor =
    MAX_LADO_PIXELES / ladoMayor;

  return {
    ancho: numeroPar(ancho * factor),
    alto: numeroPar(alto * factor)
  };

}


// =====================================================
// BITRATE DEL VIDEO
// =====================================================

function calcularBitrateVideoKbps(
  duracionSegundos,
  objetivoBytes
) {

  /*
    Dejamos margen para:
    - Audio.
    - Encabezados MP4.
    - Variaciones del codificador.
  */

  const kilobitsDisponibles =
    (objetivoBytes * 8 * 0.95) / 1000;

  const bitrateTotalKbps =
    kilobitsDisponibles / duracionSegundos;

  const bitrateVideoKbps =
    Math.floor(
      bitrateTotalKbps - AUDIO_KBPS
    );

  if (bitrateVideoKbps < 120) {

    throw new Error(
      "El video es demasiado largo para reducirlo " +
      "a menos de 50 MB con una calidad aceptable."
    );

  }

  return bitrateVideoKbps;

}


// =====================================================
// NOMBRE SEGURO PARA EL ARCHIVO
// =====================================================

function nombreSeguro(nombre) {

  return String(nombre || "video")
    .replace(/\.[^.]+$/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "video";

}


// =====================================================
// CONFIGURACIÓN DE CONVERSIÓN FFMPEG
// =====================================================

function crearArgumentosFFmpeg({
  archivoEntrada,
  archivoSalida,
  bitrateVideoKbps,
  dimensiones
}) {

  const argumentos = [

    "-i",
    archivoEntrada,

    // Seleccionamos el video principal.

    "-map",
    "0:v:0",

    // Audio opcional.

    "-map",
    "0:a?",

    // Ignoramos subtítulos.

    "-sn",

    // Códec compatible con ONN.

    "-c:v",
    "libx264",

    // Prioriza una codificación rápida.

    "-preset",
    "ultrafast",

    // Bitrate.

    "-b:v",
    `${bitrateVideoKbps}k`,

    "-maxrate",
    `${Math.round(
      bitrateVideoKbps * 1.05
    )}k`,

    "-bufsize",
    `${Math.round(
      bitrateVideoKbps * 2
    )}k`,

    // Mantenemos 30 FPS constantes.

    "-r",
    "30",

    // Formato de color compatible.

    "-pix_fmt",
    "yuv420p",

    // Perfil H.264 compatible.

    "-profile:v",
    "baseline",

    // Nivel adecuado para 720p a 30 FPS.

    "-level:v",
    "3.1"

  ];


  // Ajustamos la resolución si es necesario.

  if (dimensiones) {

    argumentos.push(
      "-vf",
      `scale=${dimensiones.ancho}:${dimensiones.alto}`
    );

  }


  // Configuración de audio y MP4.

  argumentos.push(

    "-c:a",
    "aac",

    "-b:a",
    `${AUDIO_KBPS}k`,

    "-ac",
    "2",

    // Optimiza el inicio de reproducción.

    "-movflags",
    "+faststart",

    archivoSalida

  );

  return argumentos;

}


// =====================================================
// ELIMINAR ARCHIVOS TEMPORALES
// =====================================================

async function borrarArchivoTemporal(motor, path) {

  if (!path) {
    return;
  }

  try {

    await motor.deleteFile(path);

  } catch (error) {

    // El archivo temporal puede no existir.

  }

}


// =====================================================
// EJECUTAR CONVERSIÓN
// =====================================================

async function ejecutarCompresion({
  motor,
  archivoEntrada,
  archivoSalida,
  metadatos,
  objetivoBytes
}) {

  const bitrateVideoKbps =
    calcularBitrateVideoKbps(
      metadatos.duracion,
      objetivoBytes
    );

  const dimensiones =
    calcularDimensiones(
      metadatos.ancho,
      metadatos.alto
    );

  const argumentos =
    crearArgumentosFFmpeg({
      archivoEntrada,
      archivoSalida,
      bitrateVideoKbps,
      dimensiones
    });

  const codigoSalida =
    await motor.exec(argumentos);

  if (codigoSalida !== 0) {

    throw new Error(
      "El compresor no pudo procesar este video."
    );

  }

  return {

    bitrateVideoKbps,

    datos: await motor.readFile(
      archivoSalida
    )

  };

}


// =====================================================
// CREAR ARCHIVO MP4 FINAL
// =====================================================

function crearArchivoFinal(
  datos,
  nombreOriginal
) {

  const inicio = datos.byteOffset || 0;

  const fin = inicio + datos.byteLength;

  const buffer =
    datos.buffer.slice(inicio, fin);

  return new File(

    [buffer],

    `${nombreSeguro(nombreOriginal)}-optimizado.mp4`,

    {
      type: "video/mp4",
      lastModified: Date.now()
    }

  );

}


// =====================================================
// DETECTAR ARCHIVOS GRANDES
// =====================================================

export function necesitaCompresion(file) {

  return Boolean(

    file &&

    file.type === "video/mp4" &&

    file.size > UMBRAL_COMPRESION_BYTES

  );

}


// =====================================================
// FORMATEAR TAMAÑO DEL ARCHIVO
// =====================================================

export function formatearBytes(bytes) {

  if (
    !Number.isFinite(bytes) ||
    bytes <= 0
  ) {
    return "0 MB";
  }

  if (bytes < MIB) {

    return `${(
      bytes / 1024
    ).toFixed(1)} KB`;

  }

  return `${(
    bytes / MIB
  ).toFixed(1)} MB`;

}


// =====================================================
// PREPARAR ARCHIVO PARA SUBIR A SUPABASE
// =====================================================

export async function prepararArchivoParaSubida(
  file,
  onEstado
) {

  if (!file) {

    throw new Error(
      "No se recibió ningún archivo."
    );

  }


  // Solo analizamos archivos MP4.

  if (file.type !== "video/mp4") {
    return file;
  }


  // Analizamos el video original.

  const metadatos =
    await leerMetadatosVideo(file);


  // Comprobamos que los metadatos sean válidos.

  if (
    !Number.isFinite(metadatos.duracion) ||
    !Number.isFinite(metadatos.ancho) ||
    !Number.isFinite(metadatos.alto) ||
    metadatos.duracion <= 0 ||
    metadatos.ancho <= 0 ||
    metadatos.alto <= 0
  ) {

    throw new Error(
      "No se pudo determinar la duración o resolución del video."
    );

  }


  // Detectamos videos superiores a Full HD.
  // Esto incluye 4K y 1440p.

  const esResolucionAlta =
    metadatos.ancho > 1920 ||
    metadatos.alto > 1920;


  // Solo convertimos cuando es necesario.

  if (
    !necesitaCompresion(file) &&
    !esResolucionAlta
  ) {

    return file;

  }


  // Comprobamos el límite técnico.

  if (
    file.size >= LIMITE_ENTRADA_WASM_BYTES
  ) {

    throw new Error(
      "El video supera el límite técnico de 2 GB " +
      "del compresor del navegador."
    );

  }


  // Verificamos compatibilidad del navegador.

  if (
    typeof WebAssembly === "undefined" ||
    typeof Worker === "undefined"
  ) {

    throw new Error(
      "Este navegador no permite comprimir videos automáticamente."
    );

  }


  callbackEstadoActual =
    typeof onEstado === "function"
      ? onEstado
      : null;


  const identificador =
    Date.now() +
    "-" +
    Math.random()
      .toString(36)
      .slice(2, 9);


  const archivoEntrada =
    `entrada-${identificador}.mp4`;

  const archivoSalida =
    `salida-${identificador}.mp4`;


  let motor = null;


  try {

    notificar(
      "analizando",
      `Adaptando video ${metadatos.ancho}×${metadatos.alto} para ONN…`,
      1
    );


    // Cargamos FFmpeg.

    motor =
      await obtenerMotorFFmpeg();


    notificar(
      "preparando",
      "Preparando el video para convertir…",
      10
    );


    // Leemos el archivo original.

    const datosEntrada =
      new Uint8Array(
        await file.arrayBuffer()
      );


    await motor.writeFile(
      archivoEntrada,
      datosEntrada
    );


    // Primera conversión.

    let resultado =
      await ejecutarCompresion({

        motor,

        archivoEntrada,

        archivoSalida,

        metadatos,

        objetivoBytes:
          OBJETIVO_SALIDA_BYTES

      });


    let archivoFinal =
      crearArchivoFinal(
        resultado.datos,
        file.name
      );


    /*
      Si el archivo supera el límite seguro,
      realizamos una segunda compresión.
    */

    if (
      archivoFinal.size >
      LIMITE_SEGURO_BYTES
    ) {

      notificar(
        "reajustando",
        "Ajustando nuevamente el tamaño final…",
        89
      );


      await borrarArchivoTemporal(
        motor,
        archivoSalida
      );


      const proporcion =
        LIMITE_SEGURO_BYTES /
        archivoFinal.size;


      const segundoObjetivo =
        Math.floor(
          OBJETIVO_SALIDA_BYTES *
          proporcion *
          0.90
        );


      resultado =
        await ejecutarCompresion({

          motor,

          archivoEntrada,

          archivoSalida,

          metadatos,

          objetivoBytes:
            segundoObjetivo

        });


      archivoFinal =
        crearArchivoFinal(
          resultado.datos,
          file.name
        );

    }


    // Verificamos el tamaño final.

    if (
      archivoFinal.size >
      LIMITE_SEGURO_BYTES
    ) {

      throw new Error(
        "El video se comprimió, pero todavía supera " +
        "el tamaño permitido. Probá con un video de menor duración."
      );

    }


    // Informamos que terminó.

    notificar(
      "completado",
      `Video adaptado para ONN: ${formatearBytes(file.size)} → ${formatearBytes(archivoFinal.size)}.`,
      95
    );


    return archivoFinal;


  } finally {


    // Eliminamos archivos temporales.

    if (motor) {

      await borrarArchivoTemporal(
        motor,
        archivoEntrada
      );

      await borrarArchivoTemporal(
        motor,
        archivoSalida
      );

    }


    callbackEstadoActual = null;

  }

}