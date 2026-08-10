/*
  SHELL PROMOCIONES V2
  Service Worker del reproductor TV.

  Guarda:
  - pantalla.html y recursos del reproductor.
  - respuestas GET de Supabase REST (configuración + playlist).

  NO duplica imágenes/videos de promociones aquí:
  pantalla-tv.js ya administra la caché de medios y elimina
  promociones viejas cuando dejan de estar activas.
*/

"use strict";

var APP_CACHE =
  "shell-tv-app-v1";

var API_CACHE =
  "shell-tv-api-v1";

var APP_FALLBACK =
  "/pantalla.html";

var APP_SHELL = [
  "/pantalla.html",
  "/styles.css",
  "/offline-tv.js"
];

var NETWORK_TIMEOUT_MS = 3500;


self.addEventListener(
  "install",
  function (event) {
    event.waitUntil(
      caches
        .open(APP_CACHE)
        .then(function (cache) {
          /*
            Agregamos uno por uno para que un recurso opcional
            no haga fallar toda la instalación.
          */

          return Promise.all(
            APP_SHELL.map(
              function (url) {
                return fetch(
                  url,
                  {
                    cache: "reload"
                  }
                )
                  .then(
                    function (response) {
                      if (
                        response &&
                        response.ok
                      ) {
                        return cache.put(
                          url,
                          response.clone()
                        );
                      }
                    }
                  )
                  .catch(
                    function () {
                      return null;
                    }
                  );
              }
            )
          );
        })
        .then(function () {
          return self.skipWaiting();
        })
    );
  }
);


self.addEventListener(
  "activate",
  function (event) {
    event.waitUntil(
      caches
        .keys()
        .then(function (keys) {
          return Promise.all(
            keys.map(function (key) {
              if (
                key.indexOf(
                  "shell-tv-app-"
                ) === 0 &&
                key !== APP_CACHE
              ) {
                return caches.delete(key);
              }

              if (
                key.indexOf(
                  "shell-tv-api-"
                ) === 0 &&
                key !== API_CACHE
              ) {
                return caches.delete(key);
              }

              return Promise.resolve();
            })
          );
        })
        .then(function () {
          return self.clients.claim();
        })
    );
  }
);


function esSupabaseRest(url) {
  return (
    url.hostname ===
      "vymxicqitddocazvmpbr.supabase.co" &&
    url.pathname.indexOf(
      "/rest/v1/"
    ) === 0
  );
}


function fetchConTimeout(
  request,
  timeoutMs
) {
  return new Promise(
    function (resolve, reject) {
      var terminado = false;

      var timer = setTimeout(
        function () {
          if (terminado) return;

          terminado = true;

          reject(
            new Error(
              "Tiempo de espera de red agotado."
            )
          );
        },
        timeoutMs
      );

      fetch(request)
        .then(function (response) {
          if (terminado) return;

          terminado = true;
          clearTimeout(timer);

          resolve(response);
        })
        .catch(function (error) {
          if (terminado) return;

          terminado = true;
          clearTimeout(timer);

          reject(error);
        });
    }
  );
}


function networkFirst(
  request,
  cacheName
) {
  return caches
    .open(cacheName)
    .then(function (cache) {
      var networkPromise =
        fetchConTimeout(
          request,
          NETWORK_TIMEOUT_MS
        )
          .then(function (response) {
            if (
              response &&
              response.ok
            ) {
              cache.put(
                request,
                response.clone()
              );
            }

            return response;
          });

      return networkPromise
        .catch(function () {
          return cache
            .match(
              request,
              {
                ignoreVary: true
              }
            )
            .then(function (cached) {
              if (cached) {
                return cached;
              }

              /*
                Si no había caché, dejamos que una red lenta
                tenga una última oportunidad en vez de inventar
                una respuesta vacía.
              */

              return fetch(request);
            });
        });
    });
}


function navigationNetworkFirst(
  request
) {
  return caches
    .open(APP_CACHE)
    .then(function (cache) {
      return fetchConTimeout(
        request,
        NETWORK_TIMEOUT_MS
      )
        .then(function (response) {
          if (
            response &&
            response.ok
          ) {
            cache.put(
              request,
              response.clone()
            );
          }

          return response;
        })
        .catch(function () {
          return cache
            .match(request)
            .then(function (exact) {
              if (exact) {
                return exact;
              }

              return cache.match(
                APP_FALLBACK
              );
            });
        });
    });
}


self.addEventListener(
  "fetch",
  function (event) {
    var request =
      event.request;

    if (
      !request ||
      request.method !== "GET"
    ) {
      return;
    }

    var url =
      new URL(request.url);

    /*
      Navegaciones /tv/:codigo, /h/:slug y /v/:slug:
      si no hay Internet devolvemos pantalla.html local.
    */

    if (
      request.mode === "navigate"
    ) {
      event.respondWith(
        navigationNetworkFirst(
          request
        )
      );

      return;
    }

    /*
      Configuración y playlist de Supabase:
      online = versión nueva.
      offline = última respuesta correcta.
    */

    if (esSupabaseRest(url)) {
      event.respondWith(
        networkFirst(
          request,
          API_CACHE
        )
      );

      return;
    }

    /*
      JavaScript, CSS y otros recursos del mismo dominio:
      se guardan al usarse y sirven como respaldo.
    */

    if (
      url.origin ===
      self.location.origin
    ) {
      event.respondWith(
        networkFirst(
          request,
          APP_CACHE
        )
      );
    }
  }
);
