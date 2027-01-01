'use strict';

// The RC channels something the wizard does not manage already uses: { channel, user, servo?, soft? }.
//   servo  a servo mixer rule, which a knob or slider may feed
//   soft   may be shared: a logic condition that only reads the channel, a mode without a row in the tab. Switches outside
//          the core of a Custom model leave it free, the core and the presets only warn
// Any other entry is hard: no switch, knob or ARM goes on its channel.

// A range from 900 to 2100 is on wherever the switch stands
export const dependsOnChannel = ({ start, end }) => start < end && (start > 900 || end < 2100);

export function reservedEntries(list) {
    return (list || []).map((entry) => (typeof entry === 'object' ? entry : { channel: Number(entry), user: 'a servo rule', servo: true }));
}

export const hardEntries = (list) => reservedEntries(list).filter((entry) => !entry.soft);

// The channels not even the core may take
export function blockedChannels(list) {
    return [...new Set(hardEntries(list).map((entry) => entry.channel))].sort((a, b) => a - b);
}

export function softOnly(list, channel) {
    const users = reservedEntries(list).filter((entry) => entry.channel === channel);
    return users.length > 0 && users.every((entry) => entry.soft);
}

const usersOf = (entries) => [...new Set(entries.map((entry) => entry.user))].join(', ');

export function reservedUsers(list, channel) {
    const users = reservedEntries(list).filter((entry) => entry.channel === channel);
    const hard = users.filter((entry) => !entry.soft);
    return usersOf(hard.length ? hard : users);
}

export function coreReservedFinding(list, channel, name) {
    const users = reservedUsers(list, channel);
    return {
        level: 'error', code: 'CORE_CHANNEL_RESERVED', text: `CH${channel} (${name}) cannot move in this model, but ${users} already uses it`,
        i18n: { key: 'auxiliaryRadioWizardCoreChannelReserved', params: [String(channel), name, users] },
    };
}

// A warning for each channel shared with a soft user, a note for each channel passed over.
// used: from = the first channel it could have had; feeds = a knob on the channel of a servo rule; told = another finding
// names the user already
export function reservedNotes(list, used) {
    const entries = reservedEntries(list);
    return [...new Set(entries.map((entry) => entry.channel))].sort((a, b) => a - b).flatMap((channel) => {
        const users = entries.filter((entry) => entry.channel === channel);
        const on = used.filter((u) => u.channel === channel);
        const note = (level, code, key, text, ...params) => [{ level, code, text, i18n: { key: `auxiliaryRadioWizard${key}`, params: params.map(String) } }];
        if (!on.length) {
            const all = usersOf(users);
            return used.some((u) => u.from <= channel && channel < u.channel)
                ? note('info', 'CHANNEL_SKIPPED', 'ChannelSkipped', `CH${channel} is left free, it is already used by ${all}`, channel, all) : [];
        }
        const soft = usersOf(users.filter((entry) => entry.soft));
        // a hard user is an error, except the servo rule a knob feeds
        if (!soft || on.some((u) => u.told) || users.some((entry) => !entry.soft && !(entry.servo && on.every((u) => u.feeds)))) return [];
        const names = [...new Set(on.map((u) => u.name))].join(', ');
        return note('warn', 'CHANNEL_SHARED', 'ChannelShared', `CH${channel} (${names}) is also used by ${soft}`, channel, names, soft);
    });
}
