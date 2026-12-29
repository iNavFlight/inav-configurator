/**
 * One transmitter of the dropdown through the real code (model, geometry, markup) and all checks of
 * avatarAudit.mjs. Returns null for a row without a drawing, else
 *   { findings, unknown: names without a place, moved: names whose symbol stands beside its place,
 *     svg: { front, top } (null when the data are too broken to draw) }.
 */
import { buildAvatarModel, rowAvatarModel } from '../../js/radioAvatar.js';
import { renderAvatarSvg, avatarGeometry, tiltGhosts } from '../../js/radioAvatarSvg.js';
import { buildWizardView } from '../../js/radioWizardPanel.js';
import { radioDrawing } from '../../js/radioSetup/drawings/index.js';
import { auditDrawing, auditSvg, svgTexts } from './avatarAudit.mjs';

export const TEXTS = { title: 'avatar', free: '-', locked: 'locked', notMixed: 'no channel', unverified: 'not verified', unplaced: (list) => `Not drawn, place on the radio unknown: ${list}` };

export function auditAvatar(row, { bare = false, drawing = radioDrawing(row.id) } = {}) {
    if (!drawing) return null;
    const findings = auditDrawing(row, drawing);
    const result = { findings, unknown: [], moved: [], svg: null };
    let models;
    try {
        models = [rowAvatarModel(row, drawing)];
        if (row.template) models.push(buildAvatarModel(buildWizardView({ transmitter: row.template, stage: 'mission' }), { radio: row.id, drawing }));
        models.forEach((model, i) => {
            const kind = row.template ? ['bare: ', 'template: '][i] : '';
            const svg = {};
            model.faces.forEach((face) => {
                svg[face] = renderAvatarSvg(model, face, TEXTS);
                auditSvg(svg[face]).forEach((f) => findings.push(`${kind}${face}: ${f}`));
                const here = model.elements.filter((e) => e.place && e.place.face === face);
                const names = here.map((e) => e.name).filter(Boolean);
                const texts = svgTexts(svg[face]);
                names.filter((name) => !texts.includes(name)).forEach((name) => findings.push(`${kind}${face}: name ${name} found no free place`));
                const allowed = new Set(names.concat(here.filter((e) => e.positions).flatMap((e) => e.positions.map((p) => p.label)), '?', face === 'top' ? tiltGhosts(model).map((e) => e.name) : []));
                texts.filter((t) => !allowed.has(t)).forEach((t) => findings.push(`${kind}${face}: text "${t}" is no element name`));
                if (i === 0) Object.entries(avatarGeometry(model, face).symbols).forEach(([name, s]) => { if (s.linked) result.moved.push(name); });
            });
            if (!result.svg || !bare) result.svg = svg;
        });
    } catch (e) {
        findings.push(`cannot be drawn: ${e.message}`);
        return result;
    }
    result.unknown = models[0].unplaced;
    return result;
}
