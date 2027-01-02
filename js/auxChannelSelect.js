'use strict';

/**
 * Selects the stored AUX channel in a channel dropdown.
 *
 * The dropdown only lists the channels the receiver currently reports. A stored
 * channel outside that list (smaller receiver, or none connected) is added, so
 * that saving the tab writes it back unchanged instead of as CH5.
 *
 * 255 is not a channel (it is what saving a range left on AUTO used to store),
 * so it is shown with unassignedLabel instead of a channel number.
 */
export function selectAuxChannel(select, channelIndex, unassignedLabel) {
    const value = String(channelIndex);

    if (!Array.from(select.options).some((option) => option.value === value)) {
        const label = channelIndex === 255 ? unassignedLabel : 'CH ' + (channelIndex + 5);
        select.add(new Option(label, value));
    }

    select.value = value;
}
