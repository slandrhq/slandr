# Spanish: the glossary’s proposed words

2026-11-18. One fixed word for each of Slandr’s terms, used everywhere the rest of Spanish is translated. Read each with its reason; to change one, edit its `word` and `forms` under `"es"` in packages/shared/locales/glossary.json (forms: every inflection a sentence might use, so check.mjs finds it). Then approve them all: `pnpm i18n:translate --approve-glossary es`.

| English | What it means in Slandr | Proposed | Its forms | Why |
|---|---|---|---|---|
| instance | One installation of Slandr at one address, with its own accounts (Mastodon’s sense; not a cloud computing “instance”). | instancia | instancia, instancias | Mastodon's Spanish word for the same idea; servidor would clash with server. |
| server | A community inside an instance, with channels and roles (Discord’s sense; not the computer). | servidor | servidor, servidores | Discord's word for a community; machine gets a different word. |
| machine | The computer the instance runs on, where “server” would be ambiguous. | máquina | máquina, máquinas | Clearly the computer, so it can't be mixed up with servidor; passed over equipo as too vague. |
| channel | A place in a server where people talk. | canal | canal, canales | Discord's word. |
| text channel | A channel of messages. | canal de texto | canal de texto, canales de texto | Discord's word. |
| voice channel | A channel people join for a call. | canal de voz | canal de voz, canales de voz | Discord's word. |
| forum | A channel of posts, each with a title, tags and replies. | foro | foro, foros | Plain Spanish word, same as Discord. |
| forum post | One topic in a forum, with its title and tags. | publicación de foro | publicación de foro, publicaciones de foro, publicación del foro, publicaciones del foro, publicación, publicaciones | Discord calls forum topics publicaciones; passed over tema, which clashes with theme. |
| gallery | A forum shown by its pictures. | galería | galería, galerías | Plain, direct word. |
| stage | A call with an audience: a few speak, the rest listen and may raise a hand. | escenario | escenario, escenarios | Discord's Spanish word for Stage channels. |
| on stage | Speaking in a stage. | en el escenario | en el escenario, en escenario, al escenario, del escenario, subir al escenario | Follows escenario for stage. |
| raise a hand | Asking to speak in a stage. | levantar la mano | levantar la mano, levanta la mano, levantas la mano, levantaste la mano, levantó la mano, levantan la mano, levantar una mano, mano levantada, manos levantadas | Discord's wording for requesting to speak. |
| pages channel | A channel of written pages (a wiki). | canal de páginas | canal de páginas, canales de páginas | Built from canal plus páginas, easy to read. |
| category | A group of channels in a server’s channel list. | categoría | categoría, categorías | Discord's word. |
| thread | Replies gathered under one message. | hilo | hilo, hilos | Discord's Spanish word for threads. |
| Following | The list of threads you follow. | Siguiendo | Siguiendo, siguiendo | Short list label, like the platforms' Siguiendo; also fits the reduce-motion sentence. |
| call | Voice or video in a channel or a direct message. | llamada | llamada, llamadas | Discord's word for voice or video calls. |
| screen share | Showing your screen in a call. | pantalla compartida | pantalla compartida, pantallas compartidas, compartir pantalla, compartir tu pantalla, compartes tu pantalla, compartiendo tu pantalla, compartiendo pantalla, compartió su pantalla, compartir la pantalla | Discord's Pantalla compartida; the verb forms are listed so any sentence is found. |
| watch | Choosing to see someone’s screen share in a call. | ver | ver, ves, ve, ven, viendo, verla | Plain verb, like Discord's Ver. |
| direct message | A private conversation between two people (DM for short). | mensaje directo | mensaje directo, mensajes directos, MD, MDs | Discord's term, with MD as the short form; passed over mensaje privado. |
| group | A private conversation with several people. | MD grupal | MD grupal, MD grupales, mensaje directo grupal, mensajes directos grupales, conversación grupal, conversaciones grupales, grupo, grupos | Matches MD; a bare grupo would be too vague. |
| dashboard | The page at /home, made of cards (“Dashboard” as its page name). | panel | panel, paneles, panel de control, Panel | Short and plain; panel de control is too long for a page name. |
| card | One block on the dashboard. | tarjeta | tarjeta, tarjetas | Plain word for a block; passed over bloque. |
| front page | The instance’s public page at its address (/about), with its welcome, rules, terms and news. | portada | portada, portadas, Portada | Short and clear for the public front page; passed over página de inicio, which sounds like the dashboard. |
| public server | A server anyone on the instance can find and join without an invite. | servidor público | servidor público, servidores públicos, servidora pública | Servidor plus público, straightforward. |
| Control panel | The instance’s settings area (a page name, capitalized as in English). | Panel de control | Panel de control, panel de control | The word Windows and most Spanish software use for a settings area. |
| Server settings | A server’s settings area (a page name). | Configuración del servidor | Configuración del servidor, configuración del servidor | Standard Discord wording. |
| Account settings | A person’s own settings area (a page name). | Configuración de la cuenta | Configuración de la cuenta, configuración de la cuenta | Parallel to Configuración del servidor. |
| account | A person’s sign-in on the instance. | cuenta | cuenta, cuentas | Standard word. |
| sign in | Entering your account (and “sign out”, leaving it). | iniciar sesión | iniciar sesión, inicia sesión, iniciaste sesión, iniciando sesión, inicio de sesión, sesión iniciada, cerrar sesión, cierra sesión, sesión cerrada, iniciado sesión, inicié sesión | Standard Spanish word on Discord and elsewhere; cerrar sesión covers sign out. |
| Creator | The person who set the instance up; holds every instance permission. A rank: one fixed word, capitalized. | Creador | Creador, Creadores, Creadora, Creadoras, creador, creadores, creadora, creadoras | Direct rank word for the person who set things up. |
| Admin | An instance role: runs the instance. | Admin | Admin, Admins, admin, admins | The same for everyone (el admin, la admin), short like the English, and widely used in Latin American Spanish; the page name stays Administración de la instancia. |
| Host | An instance role: may own servers. | Anfitrión | Anfitrión, Anfitriones, Anfitriona, Anfitrionas, anfitrión, anfitriones, anfitriona, anfitrionas | Anfitrión is the natural Spanish word for someone who hosts; passed over the English Host. |
| User | The instance role everyone starts with. | Usuario | Usuario, Usuarios, Usuaria, Usuarias, usuario, usuarios, usuaria, usuarias | Standard word. |
| Principal | A server’s owner (a rank, not a role). A server may give its Principal another title. The Master until 0.9.21: a server that typed “Master” as its title by hand keeps it. |  |  | Proposed again by the glossary step in 0.10.3, keeping the collegiate theme (decided 2026-10-28): not Dueño, Ministrador and Moderador. |
| Provost | The seeded server role just under the Principal (the Ministrator until 0.9.21). Provost, Principal and Proctor alliterate in English: a language may keep a theme of its own (collegiate ranks) rather than the letter. |  |  | Proposed again by the glossary step in 0.10.3, keeping the collegiate theme (decided 2026-10-28): not Dueño, Ministrador and Moderador. |
| Moderator | Someone who keeps order in a server: the everyday word, as in Discord, and an instance Admin’s Moderator view. Not the seeded role’s name (that is Proctor). | Moderador | Moderador, Moderadores, Moderadora, Moderadoras, moderador, moderadores, moderadora, moderadoras | Discord's word. |
| Proctor | The seeded server role that keeps order, just under the Provost (the Moderator until 0.9.21). |  |  | Proposed again by the glossary step in 0.10.3, keeping the collegiate theme (decided 2026-10-28): not Dueño, Ministrador and Moderador. |
| role | A set of permissions given to people in a server or on the instance (as in Discord). | rol | rol, roles | Discord's word; passed over cargo. |
| permission | One thing a role allows (as in Discord). | permiso | permiso, permisos | Discord's word. |
| member | Someone in a server (as in Discord). | miembro | miembro, miembros | Discord's word. |
| nickname | A name someone uses in one server (as in Discord). | apodo | apodo, apodos | Discord's Spanish word. |
| profile | What others see of someone: name, picture, about (as in Discord). | perfil | perfil, perfiles | Discord's word. |
| banner | The wide picture at the top of a profile or server (as in Discord). | banner | banner, banners | Discord keeps banner in Spanish; passed over pancarta. |
| status | Online, away, busy, or a line someone sets (as in Discord). | estado | estado, estados | Discord's word for a person's status. |
| badge | A small mark a server or the instance gives a person. | insignia | insignia, insignias | Discord's Spanish word for badges. |
| demo | Demo accounts and servers, made to show Slandr; the Demo tag marks them. | demo | demo, demos, demostración, demostraciones | Short, widely understood in Spanish, and fits the Demo tag. |
| showcase | The instance’s sample server, filled to show what Slandr does. | ejemplo | ejemplo, ejemplos, de ejemplo, de muestra, muestra | Plain word for a sample server (servidor de ejemplo); passed over escaparate and demostración, which would clash with demo. |
| tour | A server’s short video on its public page. | recorrido | recorrido, recorridos, tour, tours | Plain Spanish for a guided look around; passed over the English tour. |
| invite | A link to join a server (and to invite, to make one). | invitación | invitación, invitaciones, invitar, invita, invitas, invitó, invitado, invitada, invitados, invitadas | Discord's word; verb forms are included. |
| host invite | An invite that also makes the person a Host. | invitación de anfitrión | invitación de anfitrión, invitaciones de anfitrión, invitación de Anfitrión, invitaciones de Anfitrión, invitación de anfitriones, invitaciones de anfitriones | Built from invitación and Anfitrión. |
| emoji | As in Discord, a server’s own included. | emoji | emoji, emojis | Same as Discord. |
| sound | A short clip for the soundboard; also the app’s own sounds. | sonido | sonido, sonidos | Plain word. |
| soundboard | Short sounds people play in a call. | tablero de sonidos | tablero de sonidos, tableros de sonidos, tablero de sonido, Tablero de sonidos | Describes it plainly; keeps sonido as the base word. |
| mention | @name in a message, which tells that person (as in Discord). | mención | mención, menciones, mencionar, menciona, mencionan, mencionó, mencionado, mencionada, mencionados, mencionadas | Discord's word; verb forms included. |
| reaction | An emoji added under a message (as in Discord). | reacción | reacción, reacciones | Discord's word. |
| pin | Keeping a message at hand in a channel (as in Discord). | fijar | fijar, fija, fijas, fijó, fijaste, fijan, fijado, fijada, fijados, fijadas | Discord's wording: fijar mensajes, mensajes fijados. |
| forward | Sending a message on to another place (as in Discord). | reenviar | reenviar, reenvía, reenvías, reenvió, reenviaste, reenviado, reenviada, reenviados, reenviadas | Discord's word for forwarding. |
| spoiler | Text or a picture hidden until clicked (as in Discord). | spoiler | spoiler, spoilers | Discord keeps spoiler in Spanish. |
| alt text | A picture’s description for screen readers. | texto alternativo | texto alternativo, textos alternativos | Standard accessibility term in Spanish. |
| link preview | The card under a message that shows what a link is. | vista previa de enlace | vista previa de enlace, vistas previas de enlaces, vista previa del enlace, vistas previas de los enlaces, vista previa de enlaces, vista previa de los enlaces | Common wording for a preview card. |
| event | Something scheduled in a server. | evento | evento, eventos | Discord's word. |
| Interested | Marking that you want to hear when an event starts. | Me interesa | Me interesa, me interesa, te interesa, le interesa, les interesa, Interesado, interesado, interesada, interesados, interesadas | A button reading Me interesa avoids gender problems; Discord says Interesado. |
| poll | A question with choices people vote on. | encuesta | encuesta, encuestas | Discord's word. |
| timeout | A safety tool: someone can’t post or talk for a while. | aislamiento temporal | aislamiento temporal, aislamientos temporales, aislar temporalmente, aísla temporalmente, aislado temporalmente, aislada temporalmente, aislados temporalmente, aisladas temporalmente, aislaste temporalmente | Discord's Spanish wording (aislar temporalmente); passed over suspender. |
| ban | A safety tool: someone is put out of a server and can’t come back. | banear | banear, banea, baneas, baneó, baneaste, baneado, baneada, baneados, baneadas, baneo, baneos, ban, bans | Common in Latin American Spanish and on Discord; passed over vetar. |
| remove | Taking someone out of a server (they may come back with an invite), or taking a thing away. | quitar | quitar, quita, quitas, quitó, quitaste, quitan, quitado, quitada, quitados, quitadas, quité | Plain, works for a person or a thing, like Discord's Quitar. |
| held message | A message a filter held back until a moderator looks at it. | mensaje retenido | mensaje retenido, mensajes retenidos | Retenido says a message is held back; passed over pendiente. |
| filter | A list of words or patterns a server or the instance doesn’t allow. | filtro | filtro, filtros, filtro de palabras, filtros de palabras | Plain word. |
| link rules | Which links a server allows. | reglas de enlaces | reglas de enlaces, reglas de los enlaces, regla de enlaces | Short and direct. |
| slow mode | A wait between one person’s messages in a channel. | modo lento | modo lento, Modo lento | Discord's Spanish word. |
| new-member wait | A time new members wait before they can post. | espera para miembros nuevos | espera para miembros nuevos, espera de miembros nuevos, espera de los miembros nuevos, espera para nuevos miembros, espera de nuevos miembros, tiempo de espera | Says what it is in plain words. |
| lockdown | A server paused for everyone but its moderators. | cierre | cierre, cierres, cerrado, cerrada, cerrados, cerradas, cerrar, cierra, cerró | Chosen over bloqueo, which Spanish uses for blocking a person (bloquear). |
| block | Hiding someone’s messages and stopping their DMs (as in Discord); not a server’s lockdown. | bloquear | bloquear, bloquea, bloqueas, bloqueó, bloqueaste, bloqueado, bloqueada, bloqueados, bloqueadas, bloqueo, bloqueos | Discord’s Spanish word for blocking someone; added beside lockdown so the two stay apart. |
| raid | Many new accounts joining at once to disrupt a server. | raid | raid, raids | Discord keeps raid in Spanish. |
| 18 and over | The age mark on a channel. | mayores de 18 | mayores de 18, mayor de 18, mayores de 18 años, mayor de 18 años, 18 o más, 18 años o más, +18 | Plain and common wording for an age mark. |
| age-restricted | A channel only people 18 and over may open. | con restricción de edad | con restricción de edad, restricción de edad, con restricciones de edad, restricciones de edad, restringido por edad, restringida por edad, restringidos por edad, restringidas por edad | Discord's wording for age-restricted channels. |
| Sensitive | The mark on a picture hidden until clicked. | Sensible | Sensible, Sensibles, sensible, sensibles, contenido sensible | Common label for sensitive media. |
| report | A person telling moderators about a message or someone. | reporte | reporte, reportes, reportar, reporta, reportas, reportó, reportaste, reportado, reportada, reportados, reportadas | Used on Discord in Latin America; passed over denuncia. |
| problem report | A person telling the instance’s Admins that something in Slandr went wrong. | reporte de problema | reporte de problema, reportes de problemas, reporte de un problema, reporte de problemas | Built from reporte. |
| call report | The record of how a call went, for fixing call problems. | reporte de llamada | reporte de llamada, reportes de llamadas, reporte de la llamada, reportes de la llamada | Built from reporte and llamada. |
| reset request | Asking an Admin to reset a sign-in someone can’t get into. | solicitud de restablecimiento | solicitud de restablecimiento, solicitudes de restablecimiento, solicitud de restablecimiento de contraseña, solicitudes de restablecimiento de contraseña, solicitud de reinicio, solicitudes de reinicio | Clear wording; restablecer is the standard verb for resetting. |
| audit log | The record of who changed what. | registro de auditoría | registro de auditoría, registros de auditoría | Discord's word. |
| two-step sign-in | A second step at sign-in: a code from an app. | verificación en dos pasos | verificación en dos pasos, autenticación en dos pasos, autenticación de dos factores, inicio de sesión en dos pasos, 2FA | Matches the English's two steps and is a widely known phrase; 2FA kept as in the English. |
| passkey | Signing in with the device’s own lock. Use each platform’s standard word: clave de acceso, chave de acesso, clé d’accès, パスキー. | clave de acceso | clave de acceso, claves de acceso | The platforms' standard Spanish word. |
| recovery key | The key that brings back encrypted messages on a new device. | clave de recuperación | clave de recuperación, claves de recuperación | Clave matches clave de acceso; recuperación is the plain word. |
| safety number | What two people compare to check an encrypted conversation. | número de seguridad | número de seguridad, números de seguridad | Standard wording in Spanish encrypted apps. |
| Experimental | The label encryption must carry. Never stronger words: not “secure”, not “protected”. | Experimental | Experimental, Experimentales, experimental, experimentales | Same word and just as mild as the English. |
| theme | How Slandr looks: its colors and fonts. | tema | tema, temas | Discord's word. |
| theme pack | A set of themes added together. | paquete de temas | paquete de temas, paquetes de temas | Plain; the Theme package label also uses paquete. |
| server theme | A theme a server gives itself. | tema del servidor | tema del servidor, temas del servidor, tema de servidor, temas de servidor | Built from tema and servidor. |
| accent | The one color buttons, links and selections take. | acento | acento, acentos, color de acento, colores de acento | Short enough for a label; color de acento is the full form. |
| Motion | The setting for how much the app moves (Full, Calm, Off). | Movimiento | Movimiento, movimiento, movimientos | Plain word for how much the app moves. |
| compact | The denser way of showing messages. | compacto | compacto, compacta, compactos, compactas, Compacto, modo compacto | Direct word, as on Discord. |
| Storage | A Control panel page: the disk and what fills it. | Almacenamiento | Almacenamiento, almacenamiento | Standard word for disk storage. |
| Backups | A Control panel page: copies of the instance. | Copias de seguridad | Copias de seguridad, copias de seguridad, copia de seguridad, Copia de seguridad | Clear to everyone; passed over respaldo, which is regional. |
| Health | A Control panel page: how the instance’s services are running. | Salud | Salud, salud | Short page name; estado would clash with status. |
| Safety | A settings page: filters, raids and the other safety tools. | Seguridad | Seguridad, seguridad | Covers safety tools in Spanish and matches número de seguridad. |
| Guide | The in-app Guide, which shows newcomers around. | Guía | Guía, guía, Guías, guías | Plain word for a guide. |
| bot | An account a program runs (as in Discord). | bot | bot, bots | Discord keeps bot. |
| webhook | A link a program posts messages through (as in Discord). | webhook | webhook, webhooks | Discord keeps webhook. |
| token | A secret a bot or program signs in with. | token | token, tokens | Discord keeps token. |
| Beta | The mark on a language nobody fluent has read yet. | Beta | Beta, beta | Same word in Spanish. |
