import { readFileSync } from 'node:fs';
import * as firmwareReleases from '../../js/firmwareReleases.js';
import { isServoTesterOnlyFirmware } from '../../js/servoTester.js';
import { dataModule } from './dataModule.mjs';

/**
 * Runs the real tabs/firmware_flasher.js without a browser. The tab imports the
 * whole app, so its import lines are cut and replaced by the stubs below, and
 * `$` is a stand-in for the few jQuery calls its dropdowns and buttons use.
 * Requests, hex parsing and file reads wait until the test answers them.
 */

const OPTION = /<option value=["']([^"']*)["'][^>]*>([^<]*)<\/option>/g;

// "{0} - {1}".format(a, b), which js/injected_methods.js adds to every string
String.prototype.format ??= function (...args) {
    return this.replace(/\{(\d+)\}/g, (match, index) => args[index] ?? match);
};

class FakeElement {
    constructor(options = []) {
        this.options = options;
        this.selectedIndex = 0;
        this.classes = new Set();
        this.handlers = {};
        this.content = '';
        this.visible = false;
        this.checked = false;
    }
    select(value) {
        this.selectedIndex = this.options.findIndex(option => option.value === value);
    }
    trigger(type) {
        (this.handlers[type] ?? []).forEach(handler => handler.call(this, { target: { value: this.value }, preventDefault() {} }));
    }
    get selected() {
        return this.options[this.selectedIndex];
    }
    get value() {
        return this.selected?.value ?? null;
    }
}

// What $(...) returns for one fake element
function wrap(element) {
    const self = {
        length: 1,
        on(type, handler) { (element.handlers[type] ??= []).push(handler); return self; },
        trigger(type) { element.trigger(type); return self; },
        val(value) {
            if (value === undefined) return element.value;
            element.select(value);
            return self;
        },
        text(text) {
            if (text === undefined) return element.content;
            element.content = text;
            return self;
        },
        html(html) { element.content = html; return self; },
        empty() { element.options = []; element.selectedIndex = 0; return self; },
        append(option) {
            element.options.push(...(typeof option === 'string' ? parseOptions(option) : [option.option]));
            return self;
        },
        is(state) { return state === ':checked' && element.checked; },
        addClass(names) { names.split(' ').forEach(name => element.classes.add(name)); return self; },
        removeClass(names) { names.split(' ').forEach(name => element.classes.delete(name)); return self; },
        hasClass(name) { return element.classes.has(name); },
        toggle(visible) { element.visible = visible; return self; },
        each() { return self; },
    };
    for (const name of ['prop', 'attr', 'slideUp', 'slideDown', 'show', 'hide', 'keypress', 'find']) {
        self[name] = () => self;
    }
    return self;
}

// What $(...) returns for an <option>, or for none
function wrapOption(option, select) {
    const self = {
        option,
        length: option ? 1 : 0,
        val: () => option?.value,
        text: () => option?.text ?? '',
        data(key, value) {
            if (value === undefined) return option?.[key];
            option[key] = value;
            return self;
        },
        attr(name) {
            if (option && name === 'selected') select.select(option.value);
            return self;
        },
    };
    return self;
}

function parseOptions(html) {
    return [...html.matchAll(OPTION)].map(([, value, text]) => ({ value, text }));
}

/**
 * @param {string} source text of tabs/firmware_flasher.js
 * @param {string} html text of tabs/firmware_flasher.html
 */
export async function openFlasher(source, html) {
    const elements = new Map();
    const element = selector => {
        // a.flash_firmware and .flash_firmware are the same button
        const key = selector.replace(/^\w+(?=\.)/, '');
        if (!elements.has(key)) {
            const name = /^select\[name="(\w+)"\]$/.exec(key)?.[1];
            const markup = name && new RegExp(`<select name="${name}"[^]*?</select>`).exec(html)?.[0];
            elements.set(key, new FakeElement(markup ? parseOptions(markup) : []));
        }
        return elements.get(key);
    };
    element('.flash_firmware').classes.add('disabled');
    element('.load_remote_file').classes.add('disabled');

    const $ = selector => {
        if (selector instanceof FakeElement) return wrap(selector);
        if (typeof selector !== 'string') return wrap(new FakeElement());
        if (selector.startsWith('<option')) return wrapOption(parseOptions(selector)[0]);

        const [, base, filter] = /^(select\[name="\w+"\]) option(.*)$/.exec(selector) ?? [];
        if (!base) return wrap(element(selector));
        const select = element(base);
        if (filter === ':selected') return wrapOption(select.selected);
        if (filter === '') return { length: select.options.length };
        return wrapOption(select.options.find(option => filter === `[value="${option.value}"]`), select);
    };
    const requests = [];
    $.inArray = (value, array) => array.indexOf(value);
    $.get = (url, success) => {
        const request = { url, success, failure() {} };
        requests.push(request);
        return { fail(failure) { request.failure = failure; } };
    };

    const workers = [];
    class Worker {
        postMessage(text) { workers.push({ text, done: () => this.onmessage({ data: { bytes_total: text.length, text } }) }); }
    }

    const flashed = [];
    const flashOptions = [];
    const exits = [];
    const answers = { localFile: '/home/user/local.hex', confirm: true };
    let loaded = false;
    const GUI = { connect_lock: false, log() {}, load: (_html, ready) => ready(), content_ready() { loaded = true; }, operating_system: 'Linux' };
    const stubs = {
        ...firmwareReleases,
        $, GUI, Worker,
        document: {},
        window: { electronAPI: { readFile: async name => ({ data: name }) } },
        URL: class {},
        loadHtml: async () => ({ default: html }),
        i18n: { localize() {}, getMessage: (key, parameters) => [key, ...(parameters ?? [])].join('|') },
        semver: { clean: version => version, valid: () => false },
        marked: { parse: text => text },
        store: { get: (_key, fallback) => fallback, set() {} },
        dialog: {
            showOpenDialog: async () => ({ filePaths: [answers.localFile] }),
            confirm: async () => answers.confirm,
        },
        isServoTesterOnlyFirmware,
        FC: { CONFIG: null },
        PortHandler: { flush_callbacks() {} },
        BackupRestore: {
            clearLastAutoBackup() {},
            createOnCliReadyHandler: (_onProgress, onNoBackup) => onNoBackup,
            async _exitCli() { exits.push('exit'); },
        },
        FlashRestoreFlow: class {},
        CONFIGURATOR: { connection: { disconnect: closed => closed() } },
        STM32: { connect: (_port, _baud, hex, options) => { flashed.push(hex.text); flashOptions.push(options); } },
    };
    const body = source
        .replace(/^import [^;]*;$/gm, '')
        .replace("import('./firmware_flasher.html?raw')", 'loadHtml()')
        .replaceAll('import.meta.url', "''")
        .replace('export default firmwareFlasherTab;', 'return firmwareFlasherTab;');
    const { default: load } = await import(dataModule(`export default (${Object.keys(stubs)}) => {${body}};`));
    const tab = load(...Object.values(stubs));
    tab.getTarget = () => {};
    tab.initialize();
    await new Promise(resolve => setImmediate(resolve));
    if (!loaded) throw new Error('The flasher tab did not load');

    const take = part => requests.splice(requests.findIndex(request => request.url.includes(part)), 1)[0];
    const select = name => element(`select[name="${name}"]`);
    element('.target_search').options = [{ value: '' }];
    element('div#port-picker #port').options = [{ value: '/dev/ttyACM0' }];

    return {
        GUI, tab, workers, flashed, flashOptions, exits, answers, element, select,
        answer: (part, data) => take(part).success(data),
        refuse: part => take(part).failure({}),
        choose(name, value) {
            select(name).select(value);
            select(name).trigger('change');
        },
        toggleUnstable() {
            element('.show_development_releases').checked = !element('.show_development_releases').checked;
            element('.show_development_releases').trigger('click');
        },
        versions: () => select('firmware_version').options,
        note: () => (element('#firmware_variant_note').visible ? element('#firmware_variant_note p').content : null),
        canFlash: () => !element('.flash_firmware').classes.has('disabled'),
    };
}

export function readFlasher(root) {
    return ['js', 'html'].map(type => readFileSync(new URL(`tabs/firmware_flasher.${type}`, root), 'utf8'));
}
