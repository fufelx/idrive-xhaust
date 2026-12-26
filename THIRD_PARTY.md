# Third-party code

**`kit/`** is part of the app kit of
[cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps)
(commit `d44cbdc95b8ecc5a90b8367e3384ae2f75c5a799`), MIT, see [`kit/LICENSE`](kit/LICENSE).
Its Russian translation is by Иван (GitHub [Fieldistor](https://github.com/Fieldistor)).
The other glyphs are baked from the Ubuntu font family (Ubuntu Font Licence 1.0). The Barlow font in it is under the SIL Open Font License (`kit/runtime/fonts/OFL-Barlow.txt`).

Changed here:

- only the files an app build needs are kept; the Chinese, Korean and Spanish catalogs and fonts are left out;
- Russian is packed into the normal build and follows the head unit's language (`kit/tools/build.py`,
  `kit/localization/hmi-locales/ru.json`);
- `forceLanguage()` in `kit/runtime/i18n.js`, for the app's own language setting;
- this app's texts in `kit/runtime/locales/ru.json`.

The numbers of the driving modes (`apps/fufelx_exhaust/modes.js`) come from the same project's Engine Config.

No BMW, JSR or XHAUST code is in this repository. The head unit supplies BMW's SDK when it builds the app.
