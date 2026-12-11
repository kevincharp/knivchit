# Arquitectura

[English](architecture.md) | **Español**

La app es **local**: sin servidor, sin cuentas, sin telemetría. Dos piezas con stacks distintos, y es intencional.

```
 atajo global ──► extension/ (GJS, dentro de GNOME Shell)
                    │  D-Bus de sesión
                    ▼
                  app/ (Tauri v2: Rust + React)
                    ├─ backend Rust: valida, guarda, copia, fija
                    └─ frontend web: overlay, anotador, ventana principal
```

## Por qué dos partes

En GNOME sobre Wayland una aplicación no puede registrar atajos globales, colocar su propia ventana ni mantener otra encima. Solo el compositor puede, y la única vía legítima es una **extensión de GNOME Shell**, que corre en su proceso y debe ser GJS. Todo lo demás vive en `app/`, que no tiene esa restricción.

## `app/` — el producto

- **Backend (`app/src-tauri/`)**, Rust: comandos de Tauri, captura por el portal de XDG, guardado, copia al portapapeles, ventanas fijadas, ajustes y la base SQLite. Cada comando valida sus argumentos antes de tocar datos.
- **Frontend (`app/src/`)**, React 19 + TypeScript + Tailwind v4: el overlay de captura, el anotador, la ventana principal y los ajustes. **Compone la imagen final** (recorte a resolución nativa más las anotaciones) y la envía al backend. La UI habla con Rust solo a través de `app/src/lib/tauri.ts`.
- **Base de datos:** SQLite embebida. El esquema vive solo en `app/src-tauri/src/db/migrations.rs`; una migración aplicada no se edita, se añade otra.
- **Diseño:** los tokens (colores, radios, tipografía) están en `app/src/styles/theme.css`, con tema oscuro y claro.

### Base de datos (SQLite)

- SQLite embebida con `tauri-plugin-sql`. Solo `app/src-tauri/src/db/mod.rs` abre la conexión; ningún comando ni test abre una propia contra el archivo real.
- El esquema vive solo en `app/src-tauri/src/db/migrations.rs`. Una migración nueva lleva el número de versión siguiente; **una migración aplicada no se edita**, se corrige hacia adelante con otra. El SQL va siempre parametrizado.
- `settings` es una fila única (`id = 1`, forzado por un `CHECK`): toda escritura es un `UPDATE`. Las tablas de historial y capturas usan borrado real.
- Los tests corren contra `:memory:`, nunca contra un archivo compartido entre tests.

## `extension/`: el puente con el Shell

Extensión de GNOME Shell en GJS puro. Hace solo lo que exige el compositor: registrar el atajo global, grabar combinaciones de teclas, colocar la ventana principal a la derecha de la pantalla y mantener encima las capturas fijadas. Sin interfaz ni lógica de negocio. Su lógica pura está en `extension/lib/` (sin `Shell`, `Meta` ni `Main`) para poder probarse con `gjs` a secas.

## Cómo se hablan: D-Bus

Dos nombres en el bus de sesión; solo cambian a la vez en los dos lados:

- `org.knivchit.App`, expuesto por la **app** (vía `zbus`): `StartCapture` y `ShowMain` no toman argumentos ni devuelven datos; `StartCaptureAt(x, y)` es `StartCapture` más la posición del puntero, para que la captura se abra en el monitor que lo tiene. `TogglePopup` está reservado para una función futura. La app comprueba quién llama: `ShowMain`, `StartCapture` y `StartCaptureAt` solo atienden a procesos del mismo usuario cuyo ejecutable sea `gnome-shell` (que debe ser de root y no escribible por nadie más) o, solo para `ShowMain`, otro proceso de Knivchit; el resto de procesos de la sesión se rechaza con `org.freedesktop.DBus.Error.AccessDenied`, igual que cualquier llamante que no se pueda verificar. El ejecutable se identifica por su nombre, así que cualquier proceso del mismo usuario que se llame `knivchit` aún puede pedir a la app que muestre su ventana; no puede iniciar una captura. La app pide el nombre `org.knivchit.App` sin permitir que se lo reemplacen ni reemplazar a otro dueño; si al arrancar ya lo posee otro proceso que no es Knivchit, muestra una notificación de escritorio y sale con código 1.
- `org.knivchit.ClipboardService`, expuesto por la **extensión**: gestión de atajos (`GetShortcuts`, `SetShortcut`, `CheckConflicts`, `RecordShortcut`) y `AttachChannel(h fd)`, que entrega a la extensión un extremo de un `socketpair` privado (el descriptor viaja en el mensaje D-Bus; ningún texto pasa por el bus). Solo atiende a la app (mismo UID y PID que el dueño de `org.knivchit.App`, cuyo ejecutable debe ser `knivchit`, comprobado en cada llamada); cualquier otro recibe `AccessDenied`. Se rechazan aceleradores reservados o inválidos (como `Alt+F4` o `Super+L`). `RecordShortcut` captura el teclado solo durante la grabación, siempre lo libera y se niega a actuar con la sesión bloqueada.

El bus de sesión **no es confidencial** frente a otros procesos del mismo usuario, así que nada sensible (contenido del portapapeles, texto a insertar) viaja por él: usa un `socketpair` privado cuyo descriptor se pasa por D-Bus. Los tests de este contrato corren en un bus **privado** (`dbus-run-session`), nunca en el de sesión real. Cambiar una firma exige tocar los dos lados en el mismo commit.

## Camino de una captura

1. El usuario pulsa su atajo → la extensión llama a `StartCaptureAt` en la app con la posición del puntero (o pulsa el botón de la ventana principal).
2. La app oculta su ventana y pide la pantalla completa al portal de XDG (sin selector nativo).
3. Abre el overlay a pantalla completa sobre esa foto congelada.
4. El usuario dibuja la selección, la mueve o redimensiona y anota con la barra de herramientas.
5. El frontend compone el PNG final y lo envía a Rust, que lo **guarda**, lo **copia** o lo **fija** en una ventana flotante.

## Camino de una inserción (panel de emojis, en desarrollo)

1. El usuario abre el panel con su atajo → la extensión fija como destino la ventana que tenía el foco y abre una sesión.
2. Un clic en un emoji → la app lo copia y, por el comando `insert_text` (solo desde la ventana del panel, visible y con foco, y solo un emoji de su catálogo), escribe un marco en el `socketpair` privado. Elegir con Enter o Espacio solo copia.
3. La extensión exige un clic reciente en el panel, devuelve el foco al destino y, si hay un campo de texto que la aplicación no marca como contraseña, inserta el emoji por el método de entrada. No le contesta a la app; mientras la sesión sigue viva devuelve el foco al panel, que queda abierto hasta que el usuario pulsa Esc. Cualquier clic dentro del panel cuenta como ese clic, no solo uno en un emoji (límite aceptado: siguen el filtro de emoji y los topes de ritmo).
4. Cambiar de ventana o de título (p. ej. de pestaña), bloquear, 2 min sin actividad o 15 min en total cierran la sesión; desde ahí el panel solo copia. Si la extensión cierra el canal, la app lo vuelve a adjuntar (con pausa y un tope de intentos).

## Límites de módulos

| Capa | Puede importar de | Nunca |
|---|---|---|
| `app/src/components/**` | `app/src/lib/tauri.ts` | llamar a `invoke()` directamente |
| `app/src-tauri/src/dbus/**` | `app/src-tauri/src/db/` | nada del frontend |
| `app/src-tauri/src/db/**` | nada interno | abrirse desde fuera de `db/` |
| `extension/extension.js` | `extension/lib/` | ser importado por `extension/lib/` |
| `extension/lib/**` | GJS estándar, `gi://Gio` | `gi://Shell`, `gi://Meta`, `Main` |

## Fuera de la app

- **`landing/`**: sitio estático de promoción (`landing/site/` es lo que se despliega). No forma parte del build de la app. Ver [`landing/README.md`](../landing/README.md).
- **`install.sh`**: instalador del release (verifica `SHA256SUMS`).
- **`.github/workflows/`**: CI (el gate) y publicación de releases por etiqueta. Ver [`branches.es.md`](branches.es.md).

## Más detalle

[`extension/README.md`](../extension/README.md), [`app/README.md`](../app/README.md) y [`CONTRIBUTING.es.md`](../CONTRIBUTING.es.md) (comandos y reglas).
