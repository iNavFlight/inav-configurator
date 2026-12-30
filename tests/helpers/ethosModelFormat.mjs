// Checks that a model patch of the wizard (js/radioSetup/ethosModel.js) has only the keys and value kinds that Ethos 26.2
// takes for what the wizard writes: the name, free mixes of the actions weight and offset, logic switches, variables
// that a trim button changes, special functions that play a sound. Written for these
// tests; the wizard reads every model back from the Ethos simulator and sweeps it before it goes to a radio (js/main/ethosSim.js).

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const is = (ok, what) => (v, path) => (ok(v) ? [] : [`${path}: not ${what}`]);
const bool = is((v) => typeof v === 'boolean', 'true or false');
const whole = (min, max = Infinity) => is((v) => Number.isInteger(v) && v >= min && v <= max, `a whole number from ${min} to ${max}`);
const oneOf = (...names) => is((v) => names.includes(v), `one of ${names.join(', ')}`);
const text = (max = Infinity) => is((v) => typeof v === 'string' && [...v].length <= max, `a text of up to ${max} characters`);
const listOf = (item) => (v, path) => (Array.isArray(v) ? v.flatMap((x, i) => item(x, `${path}[${i}]`)) : [`${path}: not a list`]);
const orNull = (rule) => (v, path) => (v === null ? [] : rule(v, path));
const numberOr = (rule) => (v, path) => (Number.isFinite(v) ? [] : rule(v, path));

// An object with exactly these keys; the ones in optional may be missing
const record = (rules, optional = []) => (v, path) => {
    if (!isObject(v)) return [`${path}: not an object`];
    return [
        ...Object.keys(v).filter((k) => !Object.hasOwn(rules, k)).map((k) => `${path}: ${k} unknown`),
        ...Object.keys(rules).flatMap((k) => (Object.hasOwn(v, k) ? rules[k](v[k], `${path}.${k}`) : optional.includes(k) ? [] : [`${path}: ${k} missing`])),
    ];
};

const numbered = record({ category: oneOf('always_on', 'analog', 'switch_position', 'logic_switch', 'channel', 'var', 'trim', 'trim_position'), member: whole(0), options: whole(1) }, ['options']);
const special = record({ category: oneOf('special'), member: oneOf('SPECIAL_VALUE_MAX') });
const source = (v, path) => (v?.category === 'special' ? special : numbered)(v, path);
const number = is(Number.isFinite, 'a number');
const rate = record({ condition: source, value: number });
const ACTIONS = {
    weight: record({ activeCondition: source, key: text(), weight: record({ defaultValue: number, rates: listOf(rate) }) }),
    offset: record({ activeCondition: source, key: text(), offsetActive: number, offsetInactive: number }),
};
const action = (v, path) => (Object.hasOwn(ACTIONS, v?.key) ? ACTIONS[v.key](v, path) : [`${path}: action ${v?.key} unknown`]);

const model = record({
    name: text(15),
    mixes: listOf(record({
        name: text(15), key: oneOf('free'), activeCondition: source, activeFlightModes: listOf(whole(0)), input: orNull(source),
        operation: whole(0, 3), channels: listOf(record({ index: whole(1), invert: bool })), actions: listOf(action),
    })),
    logicSwitches: listOf(record({
        name: text(15), comment: text(), key: oneOf('range', 'lt', 'gt', 'and', 'or'), values: listOf(numberOr(source)), negative: bool,
        activeCondition: source, delayOn: whole(0), delayOff: whole(0), minDuration: whole(0), maxDuration: whole(0),
        confirmOn: bool, confirmOff: bool, checkInterval: whole(0),
    })),
    vars: listOf(record({
        key: whole(0), name: text(15), comment: text(), values: record({ defaultValue: number, rates: listOf(rate) }), min: number, max: number,
        actions: listOf(record({ condition: source, function: whole(0, 8), source: numberOr(source), step: number })),
    })),
    functions: listOf(record({
        enable: bool, activeCondition: source, key: oneOf('play_audio'), repeat: whole(0), skipOnModelLoad: whole(0, 1), priority: whole(0),
        resetCondition: orNull(source), voice: whole(0, 2), elements: listOf(record({ key: whole(0, 0), filename: text(31), haptic: bool })),
    })),
}, ['logicSwitches', 'vars', 'functions']);

// Ethos cuts the numbers a channel is compared with to whole %
const cut = ({ logicSwitches = [] }) => logicSwitches.filter(({ values }) => values.some((v) => v.category === 'channel') && !values.every((v) => isObject(v) || Number.isInteger(v)))
    .map(({ name }) => `logicSwitches ${name}: not in whole %`);

// What is wrong with the patch, [] = nothing
export const ethosFormatErrors = (patch) => { const errors = model(patch, 'model'); return errors.length ? errors : cut(patch); };
