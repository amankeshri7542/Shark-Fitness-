import { Hono } from 'hono';
import { ctxOf } from '../../middleware/index.js';
import { coachPhotos } from '../../services/progress-photos.js';
import { requireModule } from '../../services/licences.js';

/**
 * A member's progress photos, as their assigned coach may see them. Training
 * module (S03): the route sits under the core `/members` mount, so it carries
 * its own guard rather than taking the mount's.
 */
export const memberPhotoRoutes = new Hono();

memberPhotoRoutes.get('/:memberId/progress-photos', requireModule('training'), (c) => c.json(coachPhotos(ctxOf(c), c.req.param('memberId'))));
