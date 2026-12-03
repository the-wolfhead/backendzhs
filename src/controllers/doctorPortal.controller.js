import { findAppointmentsResilient } from '../utils/appointmentQuery.js';
import { assertFacilityTypeAllowed } from '../middleware/requireFacilityAccess.js';
// src/controllers/doctorPortal.controller.js
import prisma from '../prismaClient.js';

/** Block practice setup until credentials are approved */
function assertDoctorVerified(doctor) {
  const status = doctor?.verificationStatus || 'UNVERIFIED';
  if (status === 'VERIFIED') return null;
  return {
    error: 'Your credentials are still under review. You cannot go online or set availability until an admin verifies your account.',
    verificationStatus: status,
  };
}

/* ================================
   👤 My profile
================================== */
export const getMyProfile = async (req, res) => {
  res.json(req.doctor);
};

export const updateMyProfile = async (req, res) => {
  try {
    const { name, bio, fee, specialty, availableHours, workDays, picture } = req.body;

    if (name !== undefined && !String(name).trim()) {
      return res.status(400).json({ error: 'Name cannot be empty' });
    }

    // Availability / schedule only after verification
    if (availableHours !== undefined || workDays !== undefined) {
      const blocked = assertDoctorVerified(req.doctor);
      if (blocked) return res.status(403).json(blocked);
    }

    const updateData = {
      ...(name !== undefined ? { name: String(name).trim() } : {}),
      ...(bio !== undefined ? { bio } : {}),
      ...(fee !== undefined ? { fee: Number(fee) } : {}),
      ...(specialty !== undefined
        ? { specialty: Array.isArray(specialty) ? specialty : [specialty] }
        : {}),
      ...(availableHours !== undefined ? { availableHours } : {}),
      ...(workDays !== undefined
        ? { workDays: Array.isArray(workDays) ? workDays : [workDays] }
        : {}),
      ...(picture !== undefined ? { picture } : {}),
    };

    let doctor;
    try {
      doctor = await prisma.doctor.update({
        where: { id: req.doctor.id },
        data: updateData,
      });
    } catch (e) {
      // Returning all columns may fail if schema is ahead of DB — re-fetch base fields
      await prisma.doctor.update({
        where: { id: req.doctor.id },
        data: updateData,
      });
      doctor = { ...req.doctor, ...updateData };
    }

    // Keep the account name in sync with the public doctor profile.
    if (name !== undefined && req.doctor.userId) {
      await prisma.user.update({
        where: { id: req.doctor.userId },
        data: { name: String(name).trim() },
      });
    }

    res.json(doctor);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update profile' });
  }
};

/* ================================
   🟢 Online status
================================== */
export const setOnlineStatus = async (req, res) => {
  try {
    const { isOnline } = req.body;

    if (typeof isOnline !== 'boolean') {
      return res.status(400).json({ error: 'isOnline must be true or false' });
    }

    if (isOnline === true) {
      const blocked = assertDoctorVerified(req.doctor);
      if (blocked) return res.status(403).json(blocked);
    }

    try {
      const doctor = await prisma.doctor.update({
        where: { id: req.doctor.id },
        data: { isOnline },
        select: {
          id: true,
          name: true,
          isOnline: true,
          userId: true,
          fee: true,
          specialty: true,
          bio: true,
          picture: true,
          availableHours: true,
          workDays: true,
          rating: true,
        },
      });
      res.json({ ...doctor, verificationStatus: req.doctor.verificationStatus || 'UNVERIFIED' });
    } catch (e) {
      // Fallback without select issues
      await prisma.doctor.update({
        where: { id: req.doctor.id },
        data: { isOnline },
      });
      res.json({ ...req.doctor, isOnline });
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update online status' });
  }
};

/* ================================
   📅 My appointments
================================== */
export const getMyAppointments = async (req, res) => {
  try {
    const { status, page = 1, pageSize = 20 } = req.query;
    const take = Math.min(Number(pageSize) || 20, 100);
    const skip = (Number(page) - 1) * take;

    const where = {
      doctorId: req.doctor.id,
      ...(status ? { status } : {}),
    };

    const { appointments, total } = await findAppointmentsResilient(prisma, {
      where,
      skip,
      take,
    });

    res.json({ appointments, total, page: Number(page), pageSize: take });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch appointments', detail: err.message });
  }
};

// A doctor can confirm, cancel, or mark their own appointment complete —
// but not silently reschedule the date/time without the patient (that stays
// a customer-care action in the admin dashboard).
const DOCTOR_ALLOWED_STATUSES = ['confirmed', 'cancelled', 'completed'];

export const updateMyAppointmentStatus = async (req, res) => {
  try {
    const { status } = req.body;
    const id = Number(req.params.id);

    if (!DOCTOR_ALLOWED_STATUSES.includes(status)) {
      return res.status(400).json({
        error: `status must be one of: ${DOCTOR_ALLOWED_STATUSES.join(', ')}`,
      });
    }

    // Ownership check — a doctor can only touch their own appointments
    const existing = await prisma.appointment.findUnique({ where: { id } });
    if (!existing || existing.doctorId !== req.doctor.id) {
      return res.status(404).json({ error: 'Appointment not found' });
    }

    const appointment = await prisma.appointment.update({
      where: { id },
      data: { status },
      include: { user: { select: { id: true, name: true, email: true } } },
    });

    res.json(appointment);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update appointment' });
  }
};

/* ================================
   🏥 Facility appointments (hospital / lab)
   Doctors (and lab staff provisioned as DOCTOR accounts) can review
   hospital & lab bookings and upload results/reports.
================================== */
export const getFacilityAppointments = async (req, res) => {
  try {
    const { type, status, page = 1, pageSize = 20 } = req.query;
    const take = Math.min(Number(pageSize) || 20, 100);
    const skip = (Number(page) - 1) * take;

    let t = type ? String(type).toUpperCase() : null;
    if (!t) {
      if (req.user.role === 'HOSPITAL') t = 'HOSPITAL';
      else if (req.user.role === 'LAB') t = 'LAB';
      else t = 'LAB';
    }

    const denied = assertFacilityTypeAllowed(req.user.role, t);
    if (denied) return res.status(403).json({ error: denied });

    const where = {
      ...(status ? { status } : {}),
    };

    // Prefer type filter when column exists; helper strips it if not
    where.type = t;

    if (req.user.role === 'HOSPITAL') {
      try {
        const linked = await prisma.hospital.findFirst({
          where: { staffUserId: req.user.id },
          select: { id: true },
        });
        if (linked) where.hospitalId = linked.id;
      } catch (_) {}
    }
    if (req.user.role === 'LAB') {
      try {
        const linked = await prisma.lab.findFirst({
          where: { staffUserId: req.user.id },
          select: { id: true },
        });
        if (linked) where.labId = linked.id;
      } catch (_) {}
    }

    const { appointments, total } = await findAppointmentsResilient(prisma, {
      where,
      skip,
      take,
    });

    // If type column missing, helper may return all — filter client-side
    let list = appointments;
    if (t === 'HOSPITAL') {
      list = list.filter(
        (a) =>
          (a.type || '').toUpperCase() === 'HOSPITAL' ||
          a.hospitalId != null ||
          a.hospital
      );
    } else if (t === 'LAB') {
      list = list.filter(
        (a) =>
          (a.type || '').toUpperCase() === 'LAB' ||
          a.labId != null ||
          a.lab
      );
    }

    res.json({
      appointments: list,
      total: list.length,
      page: Number(page),
      pageSize: take,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch facility appointments', detail: err.message });
  }
};

export const updateFacilityAppointment = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { status, resultUrl, resultNotes } = req.body;

    const existing = await prisma.appointment.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Appointment not found' });

    const t = (existing.type || 'DOCTOR').toUpperCase();
    if (!['HOSPITAL', 'LAB'].includes(t)) {
      return res.status(400).json({ error: 'Not a hospital or lab appointment' });
    }

    const denied = assertFacilityTypeAllowed(req.user.role, t);
    if (denied) return res.status(403).json({ error: denied });
    if (req.user.role === 'LAB') {
      const linked = await prisma.lab.findUnique({ where: { staffUserId: req.user.id }, select: { id: true } });
      if (!linked || linked.id !== existing.labId) return res.status(403).json({ error: 'This booking belongs to another laboratory' });
    } else if (req.user.role === 'HOSPITAL') {
      const linked = await prisma.hospital.findUnique({ where: { staffUserId: req.user.id }, select: { id: true } });
      if (!linked || linked.id !== existing.hospitalId) return res.status(403).json({ error: 'This booking belongs to another hospital' });
    } else {
      return res.status(403).json({ error: 'Only the booked facility can update facility results' });
    }

    const data = {};
    if (status) {
      if (!['confirmed', 'cancelled', 'completed', 'pending', 'in-progress'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
      }
      data.status = status;
    }
    if (resultUrl !== undefined) {
      data.resultUrl = resultUrl || null;
      data.resultUploadedAt = resultUrl ? new Date() : null;
    }
    if (resultNotes !== undefined) {
      data.resultNotes = resultNotes || null;
      if (resultNotes && !data.resultUploadedAt) data.resultUploadedAt = new Date();
    }

    const appointment = await prisma.appointment.update({ where: { id }, data });
    if (t === 'LAB' && (data.resultUrl || data.resultNotes)) {
      const lab = await prisma.lab.findUnique({ where: { id: existing.labId } });
      const details = [data.resultNotes || existing.resultNotes, data.resultUrl || existing.resultUrl ? `Result file: ${data.resultUrl || existing.resultUrl}` : null].filter(Boolean).join('\n\n');
      await prisma.patientRecordEntry.create({ data: {
        patientId: existing.userId,
        providerUserId: req.user.id,
        providerName: lab?.name || 'Laboratory',
        providerType: 'LAB',
        appointmentId: existing.id,
        fileUrl: data.resultUrl || existing.resultUrl || null,
        category: 'Lab result',
        title: `Results${existing.service ? ` — ${existing.service}` : ''}`,
        content: details || 'Laboratory results uploaded.',
      } });
    }
    res.json(appointment);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update facility appointment' });
  }
};

/** Upload/attach results on the doctor's own consult */
export const uploadMyAppointmentResult = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { resultUrl, resultNotes } = req.body;

    const existing = await prisma.appointment.findUnique({ where: { id } });
    if (!existing || existing.doctorId !== req.doctor.id) {
      return res.status(404).json({ error: 'Appointment not found' });
    }

    const data = {};
    if (resultUrl !== undefined) {
      data.resultUrl = resultUrl || null;
      data.resultUploadedAt = resultUrl ? new Date() : null;
    }
    if (resultNotes !== undefined) {
      data.resultNotes = resultNotes || null;
      if (resultNotes && !data.resultUploadedAt) data.resultUploadedAt = new Date();
    }

    const appointment = await prisma.appointment.update({ where: { id }, data });
    res.json(appointment);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to upload result' });
  }
};

/* ================================
   📋 Credential verification
================================== */
export const getMyCredentials = async (req, res) => {
  try {
    const doctorId = req.doctor.id;
    let latest = null;
    try {
      latest = await prisma.doctorCredential.findFirst({
        where: { doctorId },
        orderBy: { submittedAt: 'desc' },
      });
    } catch (e) {
      // Table may not exist yet
      return res.json({
        verificationStatus: req.doctor.verificationStatus || 'UNVERIFIED',
        submission: null,
        message: 'Credential storage not ready',
      });
    }

    res.json({
      verificationStatus: req.doctor.verificationStatus || 'UNVERIFIED',
      submission: latest,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load credentials', detail: err.message });
  }
};

export const submitMyCredentials = async (req, res) => {
  try {
    const doctorId = req.doctor.id;
    const {
      licenseNumber,
      licenseBody,
      licenseExpiry,
      medicalSchool,
      graduationYear,
      specialtyClaim,
      documents,
      notes,
    } = req.body;

    if (!licenseNumber && !Array.isArray(documents)) {
      return res.status(400).json({
        error: 'Provide at least a license number or one supporting document',
      });
    }

    const data = {
      doctorId,
      licenseNumber: licenseNumber ? String(licenseNumber).trim() : null,
      licenseBody: licenseBody ? String(licenseBody).trim() : null,
      licenseExpiry: licenseExpiry ? new Date(licenseExpiry) : null,
      medicalSchool: medicalSchool ? String(medicalSchool).trim() : null,
      graduationYear: graduationYear != null && graduationYear !== '' ? Number(graduationYear) : null,
      specialtyClaim: specialtyClaim ? String(specialtyClaim).trim() : null,
      documents: Array.isArray(documents) ? documents : documents ? [documents] : [],
      notes: notes ? String(notes).trim() : null,
      status: 'PENDING',
      reviewNotes: null,
      reviewedAt: null,
      reviewedBy: null,
    };

    const submission = await prisma.doctorCredential.create({ data });

    // Mark doctor as pending review
    try {
      await prisma.doctor.update({
        where: { id: doctorId },
        data: { verificationStatus: 'PENDING' },
      });
    } catch (_) {
      // Column may not exist yet
    }

    res.status(201).json({
      submission,
      verificationStatus: 'PENDING',
      message: 'Credentials submitted for verification. An admin will review them shortly.',
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to submit credentials', detail: err.message });
  }
};
