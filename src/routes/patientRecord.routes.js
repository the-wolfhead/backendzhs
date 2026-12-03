import express from 'express';
import prisma from '../prismaClient.js';
import { authenticateToken } from '../middleware/authMiddleware.js';

const router = express.Router();
const SHARED_STATUSES = { notIn: ['cancelled', 'rejected'] };

function fail(res, status, error) {
  return res.status(status).json({ error });
}

async function providerForPatient(req, patientId) {
  const role = String(req.user?.role || '').toUpperCase();
  let provider;
  let appointmentWhere;

  if (role === 'DOCTOR') {
    const doctor = await prisma.doctor.findUnique({ where: { userId: req.user.id } });
    if (!doctor || doctor.verificationStatus !== 'VERIFIED') {
      return { error: 'A verified doctor profile is required to access patient records', status: 403 };
    }
    provider = { id: req.user.id, type: 'DOCTOR', name: doctor.name };
    appointmentWhere = { doctorId: doctor.id };
  } else if (role === 'HOSPITAL') {
    const hospital = await prisma.hospital.findUnique({ where: { staffUserId: req.user.id } });
    if (!hospital) return { error: 'No hospital is linked to this account', status: 403 };
    provider = { id: req.user.id, type: 'HOSPITAL', name: hospital.name };
    appointmentWhere = { hospitalId: hospital.id };
  } else if (role === 'LAB') {
    const lab = await prisma.lab.findUnique({ where: { staffUserId: req.user.id } });
    if (!lab) return { error: 'No laboratory is linked to this account', status: 403 };
    provider = { id: req.user.id, type: 'LAB', name: lab.name };
    appointmentWhere = { labId: lab.id };
  } else {
    return { error: 'Only doctors, hospitals, and laboratories can access a patient record', status: 403 };
  }

  const interaction = await prisma.appointment.findFirst({
    where: {
      userId: patientId,
      ...appointmentWhere,
      status: SHARED_STATUSES,
    },
    select: { id: true },
  });
  if (!interaction) {
    return { error: 'Patient records are available only for patients linked to your appointments', status: 403 };
  }
  return { provider, appointmentId: interaction.id };
}

router.get('/', authenticateToken, async (req, res) => {
  if (String(req.user?.role || '').toUpperCase() !== 'USER') {
    return fail(res, 403, 'This endpoint is for patient accounts');
  }
  try {
    const entries = await prisma.patientRecordEntry.findMany({
      where: { patientId: req.user.id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        providerName: true,
        providerType: true,
        category: true,
        title: true,
        content: true,
        fileUrl: true,
        createdAt: true,
      },
    });
    return res.json(entries);
  } catch (err) {
    console.error('Failed to load patient records:', err);
    return fail(res, 500, 'Failed to load patient records');
  }
});

router.get('/patients/:patientId', authenticateToken, async (req, res) => {
  try {
    const patient = await prisma.user.findUnique({
      where: { id: req.params.patientId },
      select: { id: true, role: true },
    });
    if (!patient || patient.role !== 'USER') return fail(res, 404, 'Patient not found');

    const access = await providerForPatient(req, patient.id);
    if (access.error) return fail(res, access.status, access.error);

    const entries = await prisma.patientRecordEntry.findMany({
      where: { patientId: patient.id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        providerName: true,
        providerType: true,
        category: true,
        title: true,
        content: true,
        fileUrl: true,
        createdAt: true,
      },
    });
    return res.json(entries);
  } catch (err) {
    console.error('Failed to load provider-visible patient records:', err);
    return fail(res, 500, 'Failed to load patient records');
  }
});

router.post('/patients/:patientId', authenticateToken, async (req, res) => {
  try {
    const patient = await prisma.user.findUnique({
      where: { id: req.params.patientId },
      select: { id: true, role: true },
    });
    if (!patient || patient.role !== 'USER') return fail(res, 404, 'Patient not found');

    const access = await providerForPatient(req, patient.id);
    if (access.error) return fail(res, access.status, access.error);

    const category = String(req.body?.category || 'General').trim().slice(0, 40);
    const title = String(req.body?.title || '').trim().slice(0, 160);
    const content = String(req.body?.content || '').trim();
    if (title.length < 3) return fail(res, 400, 'Title must be at least 3 characters');
    if (content.length < 5) return fail(res, 400, 'Record details must be at least 5 characters');
    if (content.length > 6000) return fail(res, 400, 'Record details cannot exceed 6000 characters');

    const entry = await prisma.patientRecordEntry.create({
      data: {
        patientId: patient.id,
        providerUserId: access.provider.id,
        providerName: access.provider.name,
        providerType: access.provider.type,
        appointmentId: access.appointmentId,
        category: category || 'General',
        title,
        content,
      },
      select: {
        id: true,
        providerName: true,
        providerType: true,
        category: true,
        title: true,
        content: true,
        fileUrl: true,
        createdAt: true,
      },
    });
    return res.status(201).json(entry);
  } catch (err) {
    console.error('Failed to add patient record:', err);
    return fail(res, 500, 'Failed to add patient record');
  }
});

export default router;
