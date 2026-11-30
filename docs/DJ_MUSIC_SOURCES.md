# Fuentes de música para el DJ (T08, paso 4)

Revisado el 30-11-2026 por Claude, en la rama `codex/claude-hosted-v12`. Este documento recoge **sitios de varios países e índices de GitHub** donde se puede descargar música gratis y legalmente para mezclar, y qué pistas concretas se han comprobado. No cambia el catálogo: la lista corta de abajo entra en `src/lib/dj/downloadCatalog.ts` cuando se cumplan los pasos de la última sección.

## Reglas

- **Sin YouTube ni plataformas de vídeo.** El estudio no descarga nada: el catálogo abre la página del artista y el músico importa el archivo a mano. Eso ya funciona así.
- **Una descarga gratis no es permiso para mezclar ni grabar.** Al catálogo solo entran grabaciones **CC0** o **CC BY**, comprobadas una a una en la página original del autor o del sello, no en un espejo ni en un índice.
- **Solo enlace de descubrimiento**, fuera del catálogo: licencias NC (sin uso comercial) o ND (sin obras derivadas), sitios que piden cuenta y licencias propias.
- **Presupuesto de decodificación:** una pista estéreo cabe si dura como mucho **5 min 32 s** (112 MiB de PCM `float32` a 44,1 kHz, `DJ_MAX_DECODED_BYTES`). La duración tiene que estar comprobada, no deducida del tamaño del archivo.
- **BPM:** solo si el artista lo declara. Si no, se omite. Una estimación nunca se presenta como dato.

## Fuentes por país

| País | Fuente | Licencia de la música | ¿Cuenta para descargar? | Uso en Aether Sonic | Evidencia |
| --- | --- | --- | --- | --- | --- |
| Japón | BarkTunes | CC BY 4.0 (pautas del artista) | No | Ya en el catálogo (2 pistas) | `downloadCatalog.ts` |
| Japón | PeriTune | CC BY 4.0 **solo** para pistas publicadas hasta febrero de 2026; desde marzo de 2026, términos propios (sin redistribuir el archivo suelto, sin Content ID, solo como música de fondo) | No | Apta solo para pistas anteriores a marzo de 2026. Es música de escena y fantasía, poco bailable | peritune.com/about |
| Estados Unidos | Incompetech (Kevin MacLeod) | CC BY 4.0 | No | Ya en el catálogo (2 pistas) | `downloadCatalog.ts` |
| Internacional | OpenGameArt | Por página; muchas CC0 y CC BY | No | Apta pista a pista. El campo «Author» es quien sube la obra: hay que comprobar que sea el creador | 8 páginas revisadas abajo |
| Internacional | Free Music Archive | Por pista, de CC0 a CC BY-NC-ND | Escuchar, no. Descargar: sin confirmar | Apta solo para pistas CC0 o CC BY, mirando la licencia en la página de cada pista | FAQ y páginas de pista |
| Internacional | Internet Archive (netlabels) | Por elemento; muchas NC | No | Apta solo si el elemento es CC0 o CC BY | archive.org/details/netlabels |
| Escocia | DMAdance | Términos propios para DJ | Sí (gratis) | Solo enlace | Plan, T08 |
| España | Soisloscerdos (Bunshi, *Plants*) | CC BY-NC-SA | No | Solo enlace; nunca en las demos | Plan, T08 |
| Bolivia | Neurotrance (psytrance, downtempo, techno; La Paz) | CC BY-NC-SA 4.0 | No | Solo enlace | neurotrance.org |
| GitHub | DJ Drosophila crate | Índice de 8 pistas marcadas CC0, todas de OpenGameArt | — | Es un índice, no una fuente: cada pista se verifica en origen | `LICENSES.md` del repositorio |

Los sellos latinoamericanos que encontré publican con licencias NC o ND, así que quedan como enlaces. No di con ninguno CC0 o CC BY de música de baile que se pudiera comprobar.

## Verificación pista a pista

### Índice de GitHub (DJ Drosophila crate), comprobado en OpenGameArt

| Pista | Autor | Licencia en la página | Duración | BPM | Formatos | Veredicto |
| --- | --- | --- | --- | --- | --- | --- |
| Technomania101, versión sin cambios de tempo | Fupi | CC0 | Por medir | No declarado | OGG, FLAC | Candidata. Usar `technomania101_notempochange`: la versión principal cambia de tempo |
| tEcHNo gEeK | mrpoly | CC0 | Por medir (MP3 de 1,3 MB: es corta) | No declarado | MP3 | Candidata |
| Drive | Zane Little Music | CC0 | Por medir | No declarado | MP3, WAV | Candidata. Es jazz-funk de videojuego, no música de baile |
| Ocean Trance | MintoDog | CC0 | Por medir | 140 (en el nombre del archivo) | OGG, FLAC | Candidata |
| Takeover | Deva («Abyss») | CC0 | — | — | MP3 | **Excluida.** El autor dice que la hizo con loops de Looperman: su CC0 no cubre loops de terceros, y el título y el crédito no coinciden |
| Celestial Harmony | vitalezzz | CC0 | Por medir | No declarado | MP3, WAV, FLAC | Candidata |
| Hyperspace | vitalezzz | CC0 | Por medir (el WAV de 61,5 MB podría pasar de 5:32) | No declarado | MP3, WAV | Candidata si cabe |
| Freeflow | iamoneabe | CC0 | Por medir (el WAV de 65,2 MB podría pasar de 5:32) | No declarado | MP3, WAV | Candidata si cabe |

Las páginas: `opengameart.org/content/` + `technomania101-2000s-europop-electronic-dance-music`, `techno-geek`, `drive-0`, `ocean-trance`, `kuesopop-takeover-electronic-music`, `celestial-harmony`, `hyperspace` y `freeflow`.

### Free Music Archive: Loyalty Freak Music, *ROBOT DANCE !* (2017)

El álbum se declara CC0 1.0, pero pide mirar cada pista. La página del artista no indica país.

| Pista | Duración | Licencia en la página de la pista | Veredicto |
| --- | --- | --- | --- |
| 01 Everyone is so alive | 4:15 | Sin comprobar todavía | Comprobar la página |
| 02 High Technologic Beat Explosion | 3:41 | **CC0 1.0** (electrónica, electro-punk, techno; instrumental; «AI generated? No») | **Lista**, en cuanto se confirme que la descarga no pide cuenta |
| 03 After Party | 2:57 | Sin comprobar todavía | Comprobar la página |
| 04 It feels good to be alive too | 3:40 | Sin comprobar todavía | Comprobar la página |

## Antes de añadirlas al catálogo

1. **Medir la duración** de las candidatas de OpenGameArt, y estimar el BPM con el analizador del estudio solo como ayuda, sin publicarlo como dato. Hace falta descargar estos archivos (unos 39 MB en total) a una carpeta temporal fuera de los repositorios, que no se sube a ninguna parte:
   `technomania101_notempochange.ogg` (2,9 MB), `technogeek.mp3` (1,3 MB), `drive.mp3` (3,9 MB), `ocean_trance_bpm140.ogg` (5,1 MB), `celestial_harmony.mp3` (7,6 MB), `hyperspace.mp3` (9,3 MB) y `freeflow.mp3` (8,9 MB).
2. **Confirmar a mano** si Free Music Archive pide cuenta para descargar, y la licencia de las pistas 01, 03 y 04.
3. **Ampliar la política del catálogo** en `downloadCatalog.ts`: hosts `opengameart.org` y `freemusicarchive.org`, licencia `CC0-1.0` y país «Not stated» cuando el artista no lo publica. Eso cambia unas líneas de `test_studio_dj.ts` (el test de Codex: hosts, licencias y países fijos), así que va coordinado con Codex.
4. **Escuchar** cada pista antes de fijar puntos de cue, como pide el plan.
