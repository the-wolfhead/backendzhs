import express from 'express';
import prisma from '../prismaClient.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requirePermission, requireRole } from '../middleware/roleMiddleware.js';
import { requireDoctorProfile } from '../middleware/requireDoctorProfile.js';
import { requireFacilityAccess } from '../middleware/requireFacilityAccess.js';
import {
  getMyProfile,
  updateMyProfile,
  setOnlineStatus,
  getMyAppointments,
  updateMyAppointmentStatus,
  getFacilityAppointments,
  updateFacilityAppointment,
  uploadMyAppointmentResult,
  getMyCredentials,
  submitMyCredentials,
} from '../controllers/doctorPortal.controller.js';

const router = express.Router();

const doctorOnly = [
  authenticateToken,
  requirePermission('doctor.profile'),
  requireDoctorProfile,
];

router.get('/profile', ...doctorOnly, getMyProfile);
router.patch('/profile', ...doctorOnly, updateMyProfile);
router.patch('/online', ...doctorOnly, setOnlineStatus);
router.get('/appointments', ...doctorOnly, getMyAppointments);
router.patch('/appointments/:id', ...doctorOnly, updateMyAppointmentStatus);
router.post('/appointments/:id/results', ...doctorOnly, uploadMyAppointmentResult);

router.get('/credentials', ...doctorOnly, getMyCredentials);
router.post('/credentials', ...doctorOnly, submitMyCredentials);

const facilityAccess = [authenticateToken, requireFacilityAccess];

router.get('/facility-appointments', ...facilityAccess, getFacilityAppointments);

router.get('/lab-services', ...facilityAccess, async (req, res) => {
  if (req.user.role !== 'LAB') return res.status(403).json({ error: 'Laboratory accounts only' });
  const lab = await prisma.lab.findUnique({ where: { staffUserId: req.user.id } });
  if (!lab) return res.status(404).json({ error: 'No laboratory is linked to this account' });
  const services = Array.isArray(lab.serviceCatalog) ? lab.serviceCatalog : [];
  res.json({ services });
});

router.put('/lab-services', ...facilityAccess, async (req, res) => {
  if (req.user.role !== 'LAB') return res.status(403).json({ error: 'Laboratory accounts only' });
  const lab = await prisma.lab.findUnique({ where: { staffUserId: req.user.id } });
  if (!lab) return res.status(404).json({ error: 'No laboratory is linked to this account' });
  if (!Array.isArray(req.body?.services)) return res.status(400).json({ error: 'services must be an array' });
  const services = req.body.services.map((service) => ({
    id: String(service.id || `svc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
    name: String(service.name || '').trim().slice(0, 120),
    description: String(service.description || '').trim().slice(0, 500),
    price: Math.round(Number(service.price)),
    active: service.active !== false,
  })).filter((service) => service.name.length >= 2 && Number.isFinite(service.price) && service.price > 0);
  if (services.length !== req.body.services.length) return res.status(400).json({ error: 'Each service needs a name and a price greater than zero' });
  const updated = await prisma.lab.update({ where: { id: lab.id }, data: { serviceCatalog: services, services: services.filter((s) => s.active).map((s) => s.name).join(', ') } });
  res.json({ services: updated.serviceCatalog });
});
router.patch('/facility-appointments/:id', ...facilityAccess, updateFacilityAppointment);

export default router;
