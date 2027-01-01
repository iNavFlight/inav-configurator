'use strict';

export const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// localeCompare() depends on the language of the computer
export const byCodeUnit = (a, b) => (a < b ? -1 : Number(a > b));

// Text of a value regardless of the order of object keys; undefined counts as null.
export function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (isObject(value)) return `{${Object.keys(value).sort(byCodeUnit).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
    return JSON.stringify(value === undefined ? null : value);
}

export const same = (a, b) => canonical(a) === canonical(b);

export function deepFreeze(o) {
    Object.values(o).forEach((v) => { if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v); });
    return Object.freeze(o);
}

export const clamp01 = (v) => Math.min(1, Math.max(0, v));

export function normalizeName(text) {
    return String(text ?? '').replace(/\s+/g, ' ').trim();
}

// Two names are the same when they only differ in case or white space.
export const nameKey = (name) => normalizeName(name).toLowerCase();
