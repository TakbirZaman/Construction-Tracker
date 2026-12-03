import express from 'express';
import { getAllProjects, getProjectById, createProject, updateProject, deleteProject, getProjectStats } from '../controllers/projectsController.js';
import { authenticate, requireAdmin, requireManagerOrAdmin } from '../middleware/auth.js';
import { validateId } from '../middleware/validate.js';
import { authorizeProject } from '../middleware/authorizeProject.js';
import tasksRouter from './tasks.js';
import materialsRouter from './materials.js';
import budgetRouter from './budget.js';

const router = express.Router();

router.use(authenticate);

router.get('/stats', requireManagerOrAdmin, getProjectStats);
router.get('/', getAllProjects);
router.get('/:id', validateId, authorizeProject('id'), getProjectById);
router.post('/', requireManagerOrAdmin, createProject);
router.put('/:id', validateId, requireManagerOrAdmin, authorizeProject('id'), updateProject);
router.delete('/:id', validateId, requireAdmin, authorizeProject('id'), deleteProject);

// Nested routes
router.use('/:projectId/tasks', authorizeProject('projectId'), tasksRouter);
router.use('/:projectId/materials', authorizeProject('projectId'), materialsRouter);
router.use('/:projectId/budget', authorizeProject('projectId'), budgetRouter);

export default router;
