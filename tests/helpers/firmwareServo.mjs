// A servo output as the firmware mixes it, written down by hand from servos.c:155-156, :843-874:
// sum of input x weight / 100 (input 500 = full), times the servo rate / 100, scaled on each side of
// the middle by its half of the travel, then limited to min..max. rules: [[input, weight]].
// Not rounded: the firmware cuts to whole numbers on the way, so it may be 1 us nearer to the middle.
export function firmwareServo({ min, middle, max, rate }, rules, inputs) {
    const sum = rules.reduce((v, [input, weight]) => v + (inputs[input] ?? 0) * weight / 100, 0) * rate / 100;
    const us = middle + sum * (sum > 0 ? max - middle : middle - min) / 500;
    return Math.max(min, Math.min(max, us));
}
