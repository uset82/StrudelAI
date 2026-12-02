import { Matrix4, OrthographicCamera } from 'three';
import { GARDEN_DEPTH_SHEAR } from '@/lib/synplant/botanical/sectorGeometry';

/** Camera distance along +Z. View-space z = world z − GARDEN_CAMERA_Z. */
export const GARDEN_CAMERA_Z = 600;

/**
 * Oblique "cabinet" shear matching the SVG hit layer (`projectGardenPoint`). In the y-up world frame,
 * a point (x, y, z) lands at screen (x, y + 0.27·z). Applied in view space, it carries a translation
 * term that pins the shear to world z = 0, which is the ring face.
 */
export const GARDEN_SHEAR_MATRIX = new Matrix4().set(
    1, 0, 0, 0,
    0, 1, GARDEN_DEPTH_SHEAR, GARDEN_DEPTH_SHEAR * GARDEN_CAMERA_Z,
    0, 0, 1, 0,
    0, 0, 0, 1,
);

/** Orthographic camera whose projection includes the oblique shear (pure three.js; testable in Node). */
export function createObliqueCamera(): OrthographicCamera {
    const camera = new OrthographicCamera(-1, 1, 1, -1, 1, GARDEN_CAMERA_Z * 2);
    camera.position.set(0, 0, GARDEN_CAMERA_Z);
    camera.lookAt(0, 0, 0);
    // R3F leaves the frustum of a manual camera alone on resize.
    (camera as OrthographicCamera & { manual?: boolean }).manual = true;
    camera.updateProjectionMatrix = function updateObliqueProjection(this: OrthographicCamera) {
        OrthographicCamera.prototype.updateProjectionMatrix.call(this);
        this.projectionMatrix.multiply(GARDEN_SHEAR_MATRIX);
        this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
    };
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return camera;
}
