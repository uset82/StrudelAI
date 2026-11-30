# Fuentes de música para el DJ (T08, paso 4)

Revisado el 30-11-2026 por Claude, en la rama `codex/claude-hosted-v12`. Este documento recoge **sitios de varios países e índices de GitHub** donde se puede descargar música gratis y legalmente para mezclar, y qué pistas concretas se han comprobado. Cinco de ellas ya están en `src/lib/dj/downloadCatalog.ts`.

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

| Pista | Autor | Licencia en la página | Duración medida | BPM | Formato en el catálogo | Veredicto |
| --- | --- | --- | --- | --- | --- | --- |
| Technomania101, versión sin cambios de tempo | Fupi | CC0 | 2:22 | No declarado | FLAC | **En el catálogo.** Medida en el OGG de la misma página; la versión principal cambia de tempo |
| tEcHNo gEeK | mrpoly | CC0 | 1:24 | No declarado | MP3 | **En el catálogo.** Corta |
| Drive | Zane Little Music (Estados Unidos: «here in the states») | CC0 | 1:38 | No declarado | — | Cabe, pero es jazz-funk de videojuego. Fuera, para que el catálogo siga siendo de música electrónica de baile |
| Ocean Trance | MintoDog | CC0 | 2:45 | 140 (en el nombre del archivo) | FLAC | **En el catálogo.** Medida en el OGG de la misma página |
| Takeover | Deva («Abyss») | CC0 | — | — | — | **Excluida.** El autor dice que la hizo con loops de Looperman: su CC0 no cubre loops de terceros, y el título y el crédito no coinciden |
| Celestial Harmony | Vitalezzz | CC0 | 3:10 | No declarado | MP3 | **En el catálogo** |
| Hyperspace | Vitalezzz | CC0 | 3:52 | No declarado | MP3 | **En el catálogo** |
| Freeflow | iamoneabe | CC0 | 6:10 | No declarado | — | **Excluida.** No cabe en el presupuesto estéreo de 5:32 |

Cómo se midió (30-11-2026, con permiso del usuario): se descargaron 7 archivos de `opengameart.org` (39 MB en total), cada uno en su propia carpeta temporal fuera de los repositorios, y se borraron después. Los tamaños coincidían con los publicados. La duración de los OGG sale de la posición del último paquete; la de los MP3, de contar cada trama (con el encabezado Xing/LAME como contraste cuando existe). Los perfiles de OpenGameArt no indican país, así que esas entradas dicen «Not stated».

Las páginas: `opengameart.org/content/` + `technomania101-2000s-europop-electronic-dance-music`, `techno-geek`, `drive-0`, `ocean-trance`, `kuesopop-takeover-electronic-music`, `celestial-harmony`, `hyperspace` y `freeflow`.

### Free Music Archive: Loyalty Freak Music, *ROBOT DANCE !* (2017)

El álbum se declara CC0 1.0, pero pide mirar cada pista. La página del artista no indica país.

| Pista | Duración | Licencia en la página de la pista | Veredicto |
| --- | --- | --- | --- |
| 01 Everyone is so alive | 4:15 | Sin comprobar todavía | Comprobar la página |
| 02 High Technologic Beat Explosion | 3:41 | **CC0 1.0** (electrónica, electro-punk, techno; instrumental; «AI generated? No») | **Lista**, en cuanto se confirme que la descarga no pide cuenta |
| 03 After Party | 2:57 | Sin comprobar todavía | Comprobar la página |
| 04 It feels good to be alive too | 3:40 | Sin comprobar todavía | Comprobar la página |

## Política del catálogo

`downloadCatalog.ts` exporta la política, y `test_studio_dj.ts` la comprueba desde ahí:

- `DJ_DOWNLOAD_LICENSES`: CC BY 4.0 y CC0 1.0, cada una con el enlace oficial a su licencia.
- `DJ_DOWNLOAD_HOSTS`: `barktunes.jp`, `incompetech.com` y `opengameart.org`.
- País: el que declara el artista, o «Not stated».

El test sigue exigiendo enlaces https a páginas (nunca a archivos de audio), sin usuario ni contraseña, y que cualquier par de pistas quepa a la vez en los dos decks.

## Pendiente

1. **Free Music Archive:** confirmar a mano si la descarga pide cuenta, y la licencia de las pistas 01, 03 y 04 de *ROBOT DANCE !*. Hasta entonces, `freemusicarchive.org` no está en `DJ_DOWNLOAD_HOSTS`.
2. **Escuchar** cada pista antes de fijar puntos de cue, como pide el plan. Las duraciones están medidas; la calidad musical no.
3. **Más países:** para Latinoamérica solo encontré licencias NC o ND. Una pista nueva entra solo si cumple las reglas de arriba.
