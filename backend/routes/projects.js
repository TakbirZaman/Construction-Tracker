import express from 'express';
import { getAllProjects, getProjectById, createProject, updateProject, deleteProject, getProjectStats } from '../controllers/projectsController.js';
import { authenticate, requireAdmin, requireManagerOrAdmin } from '../middleware/auth.js';
import { validateId } from '../middleware/validate.js';
import { requireProjectAccess } from '../middleware/projectAccess.js';
import tasksRouter from './tasks.js';
import materialsRouter from './materials.js';
import budgetRouter from './budget.js';

const router = express.Router();

router.use(authenticate);

router.get('/stats', getProjectStats);
router.get('/', getAllProjects);
router.get('/:id', validateId, requireProjectAccess('id'), getProjectById);
router.post('/', requireManagerOrAdmin, createProject);
router.put('/:id', validateId, requireManagerOrAdmin, requireProjectAccess('id'), updateProject);
router.delete('/:id', validateId, requireAdmin, requireProjectAccess('id'), deleteProject);

// Nested routes
router.use('/:projectId/tasks', requireProjectAccess('projectId'), tasksRouter);
router.use('/:projectId/materials', requireManagerOrAdmin, requireProjectAccess('projectId'), materialsRouter);
router.use('/:projectId/budget', requireManagerOrAdmin, requireProjectAccess('projectId'), budgetRouter);

export default router;
