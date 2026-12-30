<div align="center">

<img src="icons/128.png" width="96" alt="Sefirah Translate icon">

# Sefirah Translate

### Manga & Webtoon Translate

**Read manga, manhwa and webtoons in your own language, right on the page.**

A Chrome extension that finds the text inside comic images, translates it with Google Gemini, and draws the translation back into the speech balloons. You bring your own Gemini API key.

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest_V3-4285F4?logo=googlechrome&logoColor=white)
![Gemini API](https://img.shields.io/badge/Powered_by-Gemini_API-8E75B2?logo=googlegemini&logoColor=white)
![No build step](https://img.shields.io/badge/build-none-2f7d5b)
[![Version](https://img.shields.io/badge/version-0.7.1-555)](https://github.com/KyokaCW/Sefirah-Translate/releases)

</div>

## Why

Many series are never translated into the language you read best, and ordinary page translators cannot read text that is part of an image. This project aims to fix that: add a Gemini API key, choose a language, open a chapter and read.

> **Languages:** translates **from automatically detected source languages** into 17 languages. See [Supported languages](#supported-languages).

## Features

- **17 target languages.** Pick one from the menu; Turkish is the default.
- **In-place translation.** Lettering is replaced inside the original balloon; the artwork around it is left alone.
- **Lettering that matches.** Comic, plain, serif, handwritten or heavy style, with the weight, slant, colour, size and capitals of the original.
- **More than speech balloons.** Handles thoughts, narration, captions, system windows, signs and sound effects.
- **Translates as you scroll.** Upcoming panels are prepared before you reach them.
- **Second look.** If readable lettering seems to be left over, that part of the image is checked once more.
- **Consistent wording.** Recent lines and a running glossary are sent as context, so ranks, skills and places keep the same name.
- **Page text too.** Titles, author notes and comments can also be translated.
- **One-click original.** Switch between the translation and the original at any time.
- **Cost control.** Daily request limit, token count, estimated cost and a local cache that avoids paying twice for the same image.
- **No dependencies.** Plain JavaScript, no build step, no tracking and no server in between.

## Installation

1. Click **Code → Download ZIP** on this page and extract it, or clone the repository.
2. Open `chrome://extensions` in Chrome (version 120 or newer).
3. Turn on **Developer mode** in the top right corner.
4. Click **Load unpacked** and select the folder that contains `manifest.json`.
5. Pin the extension from the puzzle icon in the toolbar. It appears there as **Webtoon Çevirmen**.

## Adding your Gemini API key

1. Create a key in [Google AI Studio](https://aistudio.google.com/apikey).
2. Open the extension and go to **Ayarlar** (Settings).
3. Paste the key and click **Kaydet** (Save).
4. Click **Anahtarı dene** (Test key) to check it. This uses one request.

## Usage

Open a chapter, click the extension icon, choose a language under **Hedef dil** (Target language) and press the green **… Çevir** (Translate) button. Nothing is sent until you press it.

Changing the language returns the page to the original. Press the button again to translate it into the new language.

The interface is currently in Turkish:

| Button or setting | Meaning |
|---|---|
| Hedef dil | Target language |
| Türkçeye Çevir, Almancaya Çevir… | Translate to Turkish, German… |
| Orijinali Göster | Show the original |
| Durdur | Stop |
| Kaydırdıkça otomatik çevir | Keep translating while scrolling |
| Görünür sayfa metnini de Gemini’ye gönder | Also translate text on the page |
| Çeviri metin boyutu | Translated text size |
| Günlük istek sınırı | Daily request limit |
| Önbellek → Temizle | Clear the cache |

An **orange dot** next to a translation means the model was not fully sure what it read, so the wording may be wrong. Hover over it to see the original text.

### Reader controls in 0.7.0

Hover over translated lettering for the detected original. Under **Deneysel özellikler**, you can enable Alt + click to send just the detected text of one balloon for another translation. This uses quota and the replacement lasts only on the current page. The other beta uses OffscreenCanvas for local JPEG encoding. Translation still uses Gemini.

Smart reading adjusts lookahead to scrolling speed and remaining local budget. At 90% it queues only visible images. The counter tracks attempts on this device by local calendar day, not the remaining Google project quota. Page text is off by default for new installs. Check the latest stable release manually or opt in to one GitHub API check per day when opening the popup. Checks send no reading data or Gemini key. Updates are installed manually.

## Models

Choose the model under **API anahtarı, model ve sınırlar → Başlangıç modeli** (Settings). All three are listed on Gemini's free tier.

| Model | When to use it |
|---|---|
| Gemini 3.5 Flash-Lite | Default. Fastest and cheapest. |
| Gemini Helium | Newer and more capable, but costs more on the paid tier. |
| Gemini 3.1 Flash-Lite | Backup. Google plans to shut it down on 7 May 2027. |

If Google reports that a model is overloaded or its quota is used up, the extension continues with the next model for a while and says so in the popup: 3.5 Flash-Lite → 3.1 Flash-Lite → Helium. Your own free limits are shown in [Google AI Studio](https://aistudio.google.com/rate-limit).

## Updating

Changes in every version are listed under [Releases](https://github.com/KyokaCW/Sefirah-Translate/releases). To update, replace the files in your folder with the new ones, press the reload button of the extension in `chrome://extensions`, then refresh the comic page.

## Supported sites

| Site | Support |
|---|---|
| webtoons.com | Dedicated adapter |
| Other readers | Generic adapter that looks for the main column of large images. Results vary. |

Sites that block access to their image files will not work, and the extension does not try to get around that.

## Supported languages

The model detects the source language, including English, Korean, Japanese and Chinese. Detection and vertical layout are best effort. You can translate it into:

Arabic, Azerbaijani, Brazilian Portuguese, Chinese (Simplified), Dutch, French, German, Indonesian, Italian, Japanese, Korean, Polish, Russian, Spanish, Turkish, Ukrainian and Vietnamese.

Language names in the menu are in Turkish, for example *Almanca* for German and *İspanyolca* for Spanish.

To add a language, add a line to [`src/background/languages.js`](src/background/languages.js). If it needs its own font, text direction or line breaking, add it to `LANG_RULES` in [`src/content/geometry.js`](src/content/geometry.js) as well.

## Privacy and your API key

- Images, and page text if enabled, go directly from your browser to the Google Gemini API. Google's terms apply to that data.
- By default the key is kept only until Chrome closes.
- If you choose to remember it, the key is stored **unencrypted** in your Chrome profile.
- The key is never passed to the web page.
- Never commit your API key or share it in an issue.

## How it works

1. A site adapter finds the comic images and splits long strips into chunks.
2. Gemini returns the text, its translation and its approximate position as JSON.
3. The position is only a hint: the extension finds the matching paragraph in the pixels and fills its letters with the background colour.
4. The translation is fitted to the free space and drawn on a layer above the image.

```
src/
├── background/   Gemini client, prompts, settings, cache
├── content/      Site adapters, text removal, layout, rendering
└── popup/        Extension popup
```

## Known limitations

- This is an early version. Translation quality and speed depend on Gemini.
- Small or stylised lettering can be missed.
- Curved and slanted sound effects are redrawn as straight text.
- Lettering is matched with fonts already on your computer, so it is similar to the original, not identical.
- Long words are hyphenated only in Turkish and Azerbaijani. In other languages with spaces between words, a very long word makes the text smaller.

## Contributing

Bug reports and pull requests are welcome. Useful areas to help with are an English interface, more source languages and adapters for more sites. To add a site, use [`webtoons.js`](src/content/adapters/webtoons.js) as a starting point and add your file to the `FILES` list in [`popup.js`](src/popup/popup.js), before `generic.js`.

## Disclaimer

This is an unofficial project, not affiliated with Google, WEBTOON or any publisher. It is intended for personal reading. Please support the creators and respect the terms of the sites you use.
