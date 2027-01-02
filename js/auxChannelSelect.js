'use strict';

/**
 * Selects the stored AUX channel in a channel dropdown.
 *
 * The dropdown only lists the channels the receiver currently reports. A stored
 * channel outside that list (smaller receiver, or none connected) is added, so
 * that saving the tab writes it back unchanged instead of as CH5.
 */
export function selectAuxChannel(select, channelIndex) {
    const value = String(channelIndex);

    if (!Array.from(select.options).some((option) => option.value === value)) {
        select.add(new Option('CH ' + (channelIndex + 5), value));
    }

    select.value = value;
}
