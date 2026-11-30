const globals = require("globals");

// Contrat entre scripts classiques (tous chargés dans index.html, mêmes globales).
// Défini dans config.js / imposteur.js / lyrics.js / karaoke.js : voir l'ordre des <script>.
const SHARED_GLOBALS = {
  io: "readonly", YT: "readonly",
  GRAN_BACKEND: "readonly", GRAN_SUPABASE_URL: "readonly", GRAN_SUPABASE_KEY: "readonly",
  socket: "readonly", granAuth: "readonly", granAccount: "readonly", granUI: "readonly", granRouter: "readonly", granReprise: "readonly", GRAN_JEUX: "readonly", granStats: "readonly", granSalle: "readonly", granMotCache: "readonly", granSolitaire: "readonly", granGribouille: "readonly", granPuzzle: "readonly", granPuzzlePlateau: "readonly", MOT_CACHE_SOLUTIONS: "readonly", MOT_CACHE_ACCEPTES: "readonly", esc: "readonly", kk: "readonly", kkCleanup: "readonly",
  showToast: "readonly",
  topSongsWithCache: "readonly", searchWithCache: "readonly", getLyricsWithCache: "readonly",
  getSyncedLyrics: "readonly", _tryLyricsOvh: "readonly", _tryLrclibDirect: "readonly",
  _cacheStoreLyrics: "readonly", karaokeAdvance: "readonly", karaokeToggleAutoPlay: "readonly",
  // Données des jeux solo (frappe-donnees.js ; potager-donnees.js se déclare dans potager.js)
  FRAPPE_PHRASES: "readonly",
  // Seule globale d'Imposteur : lue par granAuth.inGame() (auth.js)
  currentRoomId: "writable",
};

module.exports = [
  { ignores: ["**/node_modules/**", "gran-games-design/**", "design/**", "dist/**", ".claude/**"] },
  {
    // Client : scripts classiques partageant des globales (voir config.js)
    files: ["javascript/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: { ...globals.browser, ...SHARED_GLOBALS },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": "off", // des fonctions sont appelées depuis d'autres scripts
      "no-redeclare": ["error", { builtinGlobals: false }],
      // XSS : pas de HTML construit en texte, pas de code construit en texte (la CSP de netlify.toml l'interdit aussi).
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-script-url": "error",
      "no-restricted-properties": ["error",
        ...["innerHTML", "outerHTML", "insertAdjacentHTML", "srcdoc", "createContextualFragment", "setHTMLUnsafe"].map((property) => ({ property, message: "Utiliser granUI.el() ou textContent." })),
        { object: "document", property: "write", message: "Utiliser granUI.el()." },
      ],
    },
  },
  {
    files: ["backend/**/*.js", "eslint.config.js"],
    languageOptions: { ecmaVersion: 2022, sourceType: "commonjs", globals: globals.node },
    rules: { "no-undef": "error", "no-unused-vars": ["warn", { argsIgnorePattern: "^_" }] },
  },
];
