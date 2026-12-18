# Slandr’s glossary

Slandr’s own terms, what each means here, and the one word each language uses for it, so a person learns a word once
and finds it the same everywhere. Made from [glossary.json](glossary.json) by `pnpm i18n:translate`: change the
JSON, not this page. A language’s words are proposed by `pnpm i18n:translate --glossary <lang>` (with a reason for
each, on `review/<lang>-glossary.md`), and the user approves them with `--approve-glossary <lang>` before the rest of
that language is translated. The house style is [STYLE.md](STYLE.md).

**The fixed-name rules.** Brand and company names are never translated. Theme and set names stay as names. A passkey
is each platform’s own word for it. “Experimental” never gets stronger words. What people type (`@everyone`, `from:`)
stays as typed.

## Where each language is

- **Spanish (es):** proposed, waiting for the user
- **Portuguese (Brazil) (pt-BR):** not proposed yet
- **French (fr):** not proposed yet
- **Japanese (ja):** not proposed yet

## Kept as they are

| Name | What it is |
|---|---|
| Slandr | The product. Never translated, never lower-cased in a sentence. |
| Candr | The company’s edition of Slandr for organizations. Never translated. |
| Candr Pay | Candr’s payments. Never translated. |
| Discord | Another company’s app. Its name stays. |
| Google | Another company’s name. It stays. |
| GitHub | Another company’s name. It stays. |
| Klipy | The GIF search service. Its name stays. |
| LiveKit | The voice and video server. Its name stays. |
| Stripe | The payments company. Its name stays. |
| OpenID Connect | A sign-in standard. Its name stays. |
| WebRTC | A protocol’s name. It stays. |
| SMTP | A protocol’s name (email). It stays. |
| DNS | A protocol’s name (addresses). It stays. |
| @everyone | What people type to mention a whole server. It stays exactly as typed. |
| @here | What people type to mention who is online. It stays exactly as typed. |
| GIF | An animated picture. "GIF" stays GIF (a plural may follow the language’s way). |
| from:, in:, has: | Search words people type in the search box. They stay as typed. |
| Midnight | A built-in theme’s name (beside Light and Dark, which are words and are translated). It stays a name. |
| Daybreak | A theme’s name in a theme pack. It stays a name. |
| Vice | A theme’s name in a theme pack. It stays a name. |
| Paper Set | A theme pack’s name. It stays a name. |
| Developer Set | A theme pack’s name. It stays a name. |

## Slandr’s terms

| Term | What it means in Slandr | es | pt-BR | fr | ja |
|---|---|---|---|---|---|
| instance | One installation of Slandr at one address, with its own accounts (Mastodon’s sense; not a cloud computing “instance”). | instancia |  |  |  |
| server | A community inside an instance, with channels and roles (Discord’s sense; not the computer). | servidor |  |  |  |
| machine | The computer the instance runs on, where “server” would be ambiguous. | máquina |  |  |  |
| channel | A place in a server where people talk. | canal |  |  |  |
| text channel | A channel of messages. | canal de texto |  |  |  |
| voice channel | A channel people join for a call. | canal de voz |  |  |  |
| forum | A channel of posts, each with a title, tags and replies. | foro |  |  |  |
| forum post | One topic in a forum, with its title and tags. | publicación de foro |  |  |  |
| gallery | A forum shown by its pictures. | galería |  |  |  |
| stage | A call with an audience: a few speak, the rest listen and may raise a hand. | escenario |  |  |  |
| on stage | Speaking in a stage. | en el escenario |  |  |  |
| raise a hand | Asking to speak in a stage. | levantar la mano |  |  |  |
| pages channel | A channel of written pages (a wiki). | canal de páginas |  |  |  |
| category | A group of channels in a server’s channel list. | categoría |  |  |  |
| thread | Replies gathered under one message. | hilo |  |  |  |
| Following | The list of threads you follow. | Siguiendo |  |  |  |
| call | Voice or video in a channel or a direct message. | llamada |  |  |  |
| screen share | Showing your screen in a call. | pantalla compartida |  |  |  |
| watch | Choosing to see someone’s screen share in a call. | ver |  |  |  |
| direct message | A private conversation between two people (DM for short). | mensaje directo |  |  |  |
| group | A private conversation with several people. | MD grupal |  |  |  |
| dashboard | The page at /home, made of cards (“Dashboard” as its page name). | panel |  |  |  |
| card | One block on the dashboard. | tarjeta |  |  |  |
| front page | The instance’s public page at its address (/about), with its welcome, rules, terms and news. | portada |  |  |  |
| public server | A server anyone on the instance can find and join without an invite. | servidor público |  |  |  |
| Control panel | The instance’s settings area (a page name, capitalized as in English). | Panel de control |  |  |  |
| Server settings | A server’s settings area (a page name). | Configuración del servidor |  |  |  |
| Account settings | A person’s own settings area (a page name). | Configuración de la cuenta |  |  |  |
| account | A person’s sign-in on the instance. | cuenta |  |  |  |
| sign in | Entering your account (and “sign out”, leaving it). | iniciar sesión |  |  |  |
| Creator | The person who set the instance up; holds every instance permission. A rank: one fixed word, capitalized. | Creador |  |  |  |
| Admin | An instance role: runs the instance. | Admin |  |  |  |
| Host | An instance role: may own servers. | Anfitrión |  |  |  |
| User | The instance role everyone starts with. | Usuario |  |  |  |
| Principal | A server’s owner (a rank, not a role). A server may give its Principal another title. The Master until 0.9.21: a server that typed “Master” as its title by hand keeps it. |  |  |  |  |
| Provost | The seeded server role just under the Principal (the Ministrator until 0.9.21). Provost, Principal and Proctor alliterate in English: a language may keep a theme of its own (collegiate ranks) rather than the letter. |  |  |  |  |
| Moderator | Someone who keeps order in a server: the everyday word, as in Discord, and an instance Admin’s Moderator view. Not the seeded role’s name (that is Proctor). | Moderador |  |  |  |
| Proctor | The seeded server role that keeps order, just under the Provost (the Moderator until 0.9.21). |  |  |  |  |
| role | A set of permissions given to people in a server or on the instance (as in Discord). | rol |  |  |  |
| permission | One thing a role allows (as in Discord). | permiso |  |  |  |
| member | Someone in a server (as in Discord). | miembro |  |  |  |
| nickname | A name someone uses in one server (as in Discord). | apodo |  |  |  |
| profile | What others see of someone: name, picture, about (as in Discord). | perfil |  |  |  |
| banner | The wide picture at the top of a profile or server (as in Discord). | banner |  |  |  |
| status | Online, away, busy, or a line someone sets (as in Discord). | estado |  |  |  |
| badge | A small mark a server or the instance gives a person. | insignia |  |  |  |
| demo | Demo accounts and servers, made to show Slandr; the Demo tag marks them. | demo |  |  |  |
| showcase | The instance’s sample server, filled to show what Slandr does. | ejemplo |  |  |  |
| tour | A server’s short video on its public page. | recorrido |  |  |  |
| invite | A link to join a server (and to invite, to make one). | invitación |  |  |  |
| host invite | An invite that also makes the person a Host. | invitación de anfitrión |  |  |  |
| emoji | As in Discord, a server’s own included. | emoji |  |  |  |
| sound | A short clip for the soundboard; also the app’s own sounds. | sonido |  |  |  |
| soundboard | Short sounds people play in a call. | tablero de sonidos |  |  |  |
| mention | @name in a message, which tells that person (as in Discord). | mención |  |  |  |
| reaction | An emoji added under a message (as in Discord). | reacción |  |  |  |
| pin | Keeping a message at hand in a channel (as in Discord). | fijar |  |  |  |
| forward | Sending a message on to another place (as in Discord). | reenviar |  |  |  |
| spoiler | Text or a picture hidden until clicked (as in Discord). | spoiler |  |  |  |
| alt text | A picture’s description for screen readers. | texto alternativo |  |  |  |
| link preview | The card under a message that shows what a link is. | vista previa de enlace |  |  |  |
| event | Something scheduled in a server. | evento |  |  |  |
| Interested | Marking that you want to hear when an event starts. | Me interesa |  |  |  |
| poll | A question with choices people vote on. | encuesta |  |  |  |
| timeout | A safety tool: someone can’t post or talk for a while. | aislamiento temporal |  |  |  |
| ban | A safety tool: someone is put out of a server and can’t come back. | banear |  |  |  |
| remove | Taking someone out of a server (they may come back with an invite), or taking a thing away. | quitar |  |  |  |
| held message | A message a filter held back until a moderator looks at it. | mensaje retenido |  |  |  |
| filter | A list of words or patterns a server or the instance doesn’t allow. | filtro |  |  |  |
| link rules | Which links a server allows. | reglas de enlaces |  |  |  |
| slow mode | A wait between one person’s messages in a channel. | modo lento |  |  |  |
| new-member wait | A time new members wait before they can post. | espera para miembros nuevos |  |  |  |
| lockdown | A server paused for everyone but its moderators. | cierre |  |  |  |
| block | Hiding someone’s messages and stopping their DMs (as in Discord); not a server’s lockdown. | bloquear |  |  |  |
| raid | Many new accounts joining at once to disrupt a server. | raid |  |  |  |
| 18 and over | The age mark on a channel. | mayores de 18 |  |  |  |
| age-restricted | A channel only people 18 and over may open. | con restricción de edad |  |  |  |
| Sensitive | The mark on a picture hidden until clicked. | Sensible |  |  |  |
| report | A person telling moderators about a message or someone. | reporte |  |  |  |
| problem report | A person telling the instance’s Admins that something in Slandr went wrong. | reporte de problema |  |  |  |
| call report | The record of how a call went, for fixing call problems. | reporte de llamada |  |  |  |
| reset request | Asking an Admin to reset a sign-in someone can’t get into. | solicitud de restablecimiento |  |  |  |
| audit log | The record of who changed what. | registro de auditoría |  |  |  |
| two-step sign-in | A second step at sign-in: a code from an app. | verificación en dos pasos |  |  |  |
| passkey | Signing in with the device’s own lock. Use each platform’s standard word: clave de acceso, chave de acesso, clé d’accès, パスキー. | clave de acceso |  |  |  |
| recovery key | The key that brings back encrypted messages on a new device. | clave de recuperación |  |  |  |
| safety number | What two people compare to check an encrypted conversation. | número de seguridad |  |  |  |
| Experimental | The label encryption must carry. Never stronger words: not “secure”, not “protected”. | Experimental |  |  |  |
| theme | How Slandr looks: its colors and fonts. | tema |  |  |  |
| theme pack | A set of themes added together. | paquete de temas |  |  |  |
| server theme | A theme a server gives itself. | tema del servidor |  |  |  |
| accent | The one color buttons, links and selections take. | acento |  |  |  |
| Motion | The setting for how much the app moves (Full, Calm, Off). | Movimiento |  |  |  |
| compact | The denser way of showing messages. | compacto |  |  |  |
| Storage | A Control panel page: the disk and what fills it. | Almacenamiento |  |  |  |
| Backups | A Control panel page: copies of the instance. | Copias de seguridad |  |  |  |
| Health | A Control panel page: how the instance’s services are running. | Salud |  |  |  |
| Safety | A settings page: filters, raids and the other safety tools. | Seguridad |  |  |  |
| Guide | The in-app Guide, which shows newcomers around. | Guía |  |  |  |
| bot | An account a program runs (as in Discord). | bot |  |  |  |
| webhook | A link a program posts messages through (as in Discord). | webhook |  |  |  |
| token | A secret a bot or program signs in with. | token |  |  |  |
| Beta | The mark on a language nobody fluent has read yet. | Beta |  |  |  |
