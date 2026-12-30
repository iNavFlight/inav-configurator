'use strict';

// The RC channels something the wizard does not manage already uses, as one list for every model.
// An entry: { channel, user, servo?, soft? }
//   channel  RC channel, 1-based
//   user     who has it, as the finding names it
//   servo    a servo mixer rule: a knob or slider may feed the channel, that is what it is for
//   soft     it may be shared: a logic condition that only reads the channel, a mode without a row in the tab. In a Custom
//            model the switches outside the core leave it free; the core and the presets stay where they are and only warn
// Any other entry is hard: no switch, knob or ARM goes on its channel. A plain channel number counts as a servo rule.

// Whether a mode or adjustment range depends on its channel at all: one from 900 to 2100 is on wherever the switch stands
export const dependsOnChannel = ({ start, end }) => start < end && (start > 900 || end < 2100);

export function reservedEntries(list) {
    return (list || []).map((entry) => (typeof entry === 'object' ? entry : { channel: Number(entry), user: 'a servo rule', servo: true }));
}

export const hardEntries = (list) => reservedEntries(list).filter((entry) => !entry.soft);

// The channels not even the core may take, ascending
export function blockedChannels(list) {
    return [...new Set(hardEntries(list).map((entry) => entry.channel))].sort((a, b) => a - b);
}

// Whether the channel may be shared: somebody has it, and only soft users
export function softOnly(list, channel) {
    const users = reservedEntries(list).filter((entry) => entry.channel === channel);
    return users.length > 0 && users.every((entry) => entry.soft);
}

const usersOf = (entries) => [...new Set(entries.map((entry) => entry.user))].join(', ');

// Who has the channel, for the text of a finding; the soft ones when there is nobody else. '' = nobody
export function reservedUsers(list, channel) {
    const users = reservedEntries(list).filter((entry) => entry.channel === channel);
    const hard = users.filter((entry) => !entry.soft);
    return usersOf(hard.length ? hard : users);
}

// A channel of the fixed core that is taken, the same for the Custom model and the presets. name: its switch or function
export function coreReservedFinding(list, channel, name) {
    const users = reservedUsers(list, channel);
    return {
        level: 'error', code: 'CORE_CHANNEL_RESERVED', text: `CH${channel} (${name}) cannot move in this model, but ${users} already uses it`,
        i18n: { key: 'auxiliaryRadioWizardCoreChannelReserved', params: [String(channel), name, users] },
    };
}

// What the model has to say about the list besides its errors: a warning for each channel it shares with a soft user, a
// note for each channel it passed over.
//   used: [{ channel, name, from?, feeds?, told? }], one for every switch, knob or function on a channel
//     from   the first channel it could have had, missing = it does not look for one
//     feeds  a knob or slider on the channel of a servo rule
//     told   an error or note of its own names the user already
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
