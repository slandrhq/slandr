# How Slandr reads in each language

The house style for every translation of Slandr's own words, one section a language. The translating script
(`pnpm i18n:translate`, [CONTRIBUTING.md](../../../CONTRIBUTING.md#translating-slandr)) gives the section for "Every
language" and the language's own to the translator and the second reader with each request, and a reviewer reads with
it beside them. Slandr's own terms, each with one fixed word per language, are in [GLOSSARY.md](GLOSSARY.md).

Each language's section is found by the code in its heading, so keep `(es)`, `(pt-BR)`, `(fr)` and `(ja)` there.

## Every language

- **Plain words and short sentences.** Say what happens ("Your message was sent"), not what something is. A person
  should understand a line the first time they read it, on a phone, in a hurry.
- **Sentence case.** Only the first word and names take a capital: "Server settings", not "Server Settings". Keep the
  capitals the English gives a page's name or a rank (Control panel, Principal) where the glossary says so.
- **No em-dash asides.** Use a colon, a comma or two sentences. check.mjs refuses an em dash (—).
- **Keep every placeholder and tag exactly.** `{{name}}`, `{{count}}`, `{{count, number}}`, `{{when, datetime}}`,
  `$t(…)`, `<1>…</1>`, `<strong>…</strong>`: the same ones, as many times, spelled the same. Move them where the
  sentence needs them; translate the words between a tag's ends; never translate inside the braces or a tag's name.
- **Counts give every form the language has.** A count's English has a singular and a plural; a translation gives
  exactly the forms its language has (CLDR's): Spanish, Portuguese and French have `one`, `many` and `other`, Japanese
  only `other`. Keep `{{count}}` in each form.
- **Never translate** people's names, brand and company names (Slandr, Candr, Discord, Stripe…), what people type
  (`@everyone`, `@here`, search words such as `from:`), code, commands, file names, addresses, and keyboard keys.
- **"…" on a button that opens more** (a dialog, a menu), as in English.
- **The words of the glossary,** always the same word for the same thing, so a person learns it once.
- **"Experimental"** stays exactly as mild as the English. Never stronger words about safety or security than the
  English uses.
- **No gender for the reader where the language allows it** (decided 2026-10-28). Slandr doesn't know
  how anyone is addressed, so a sentence to the reader is worded so it needs no gender: a noun or an impersonal form
  for an adjective about them ("Te damos la bienvenida", not "Bienvenido"; "Boas-vindas", not "Bem-vindo"; "Bienvenue",
  not "Bienvenu·e"). A rank's or role's label that can't be worded around takes the masculine as the language's
  default (Creador, Moderador), as the glossary gives it. Never slashes (bienvenido/a), @, x, the middle dot, or -e
  endings.
- **A line too long for its place** is worse than a shorter word: a button or a label should stay about the English's
  length. check.mjs warns past 1.6 times the English (2 times under 12 characters).

## Spanish (es)

- **Neutral Latin American Spanish,** the words a person in Mexico, Colombia or Argentina reads without stopping: no
  vosotros, no words only Spain uses (ordenador, móvil: write computadora, celular or teléfono).
- **Tú** in sentences ("Tu mensaje se envió"), never usted.
- **The infinitive on buttons and menu items:** "Guardar", "Cancelar", "Abrir", not "Guarda".
- Opening marks: ¿…? and ¡…!.
- Sentence case as in English (Spanish does this naturally): "Configuración del servidor".
- A count's `many` form is for large round numbers (1.000.000): "{{count}} de mensajes".

## Portuguese, Brazil (pt-BR)

- **Brazilian Portuguese** and its words: tela, celular, arquivo, usuário; not Portugal's (ecrã, telemóvel, ficheiro).
- **Você** in sentences ("Sua mensagem foi enviada"); never tu, never o senhor.
- **The infinitive on buttons and menu items:** "Salvar", "Cancelar", "Abrir".
- Sentence case: "Configurações do servidor".
- A count's `one` form is used for 0 and 1 ("0 membro", "1 membro"): keep `{{count}}` in it. Its `many` form is for
  large round numbers: "{{count}} de mensagens".

## French (fr)

- **Vous** in sentences ("Votre message a été envoyé"), the standard in software and right for the schools and
  institutions that run Slandr; never tu.
- **The infinitive on buttons and menu items:** "Enregistrer", "Annuler", "Ouvrir".
- **A narrow no-break space (U+202F) before : ; ! ?** and inside guillemets: « ainsi ». check.mjs warns where it's
  missing.
- **Guillemets « » for quotes,** and the curly apostrophe (’): « l’instance ».
- Sentence case: "Paramètres du serveur".
- A count's `one` form is used for 0 and 1 ("0 membre"): keep `{{count}}` in it. Its `many` form is for large round
  numbers: "{{count}} de messages".

## Japanese (ja)

- **です・ます in sentences** ("メッセージを送信しました"), plain nouns or the dictionary form on buttons and labels
  ("保存", "キャンセル", "開く").
- **No "you" (あなた)** unless the sentence needs it; Japanese leaves the person out.
- **Full-width punctuation** in Japanese text (。、「」！？：（）), no spaces between Japanese words, half-width
  digits and Latin letters. check.mjs warns at half-width punctuation beside Japanese.
- Product names stay in Latin letters (Slandr, Discord); the rank names and Slandr's other terms are the glossary's
  words, in katakana where that is the usual way.
- Counts have one form, `other`: "{{count}} 件のメッセージ", with a counter word where Japanese uses one.
