import * as THREE from 'three';

/** Labels need a canvas in the browser; in Node a 1x1 texture stands in. */
export const stubTexture = () => new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);

export const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

/** Independent rotation: a point turned about a joint by deg, with three.js's own axis-angle code. */
export function turn(point, joint, deg) {
    return v3(point).sub(v3(joint.origin)).applyAxisAngle(v3(joint.axis).normalize(), THREE.MathUtils.degToRad(deg)).add(v3(joint.origin));
}
