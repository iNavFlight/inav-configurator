'use strict';

// Voices of the wizard's announcements. Each voice is a folder below resources/radio_voices named after its id,
// with one file <id><sound>.wav per sound of SOUND_FILES (presets.js) and ACRO_SOUND. The id at the front keeps the files
// apart from the sound pack of the radio and from each other: they go into the folder of the language the radio is set to
// (EdgeTX plays from no other, functions.cpp playCustomFunctionFile()), on Ethos into every voice folder
// (js/main/ethosStorage.js), whatever language the voice speaks. An id has 2
// characters, a sound 6 at most: EdgeTX stores 8 (LEN_FUNCTION_NAME).
// Offered is a voice whose folder is there. name: as in the dropdown, in the voice's own language.
export const VOICES = Object.freeze([
    { id: 'en', name: 'English' },
    { id: 'de', name: 'Deutsch' },
    { id: 'fr', name: 'Français' },
    { id: 'it', name: 'Italiano' },
    { id: 'es', name: 'Español' },
    { id: 'pt', name: 'Português' },
]);

export const DEFAULT_VOICE = 'en';
const DEFAULT_LANGUAGE = 'en';   // EdgeTX without ttsLanguage in radio.yml

export const isVoice = (id) => VOICES.some((voice) => voice.id === id);

// The files of announcements <voice id><sound>: [{ voice, file }]
export const soundFiles = (names) => names.map((name) => ({ voice: name.slice(0, 2), file: `${name}.wav` }));

// Announcements of the wizard's voices a model file plays: [{ voice, file }], each once
export function modelSounds(modelText) {
    const names = new Set([...modelText.matchAll(/^\s*def: "([a-z0-9]{3,8}),1,!1x"\s*$/gm)].map((m) => m[1]));
    return soundFiles([...names].filter((name) => isVoice(name.slice(0, 2))));
}

// Folder below SOUNDS/ the radio plays from
export function soundLanguage(radioYml) {
    const found = /^ttsLanguage:\s*"?([a-z]{2})"?\s*$/m.exec(radioYml);
    return found ? found[1] : DEFAULT_LANGUAGE;
}
