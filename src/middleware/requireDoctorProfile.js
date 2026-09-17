// src/middleware/requireDoctorProfile.js
//
// Use after authenticateToken + requireRole('DOCTOR'). Attaches the
// requesting doctor's own Doctor row as req.doctor.
import prisma from '../prismaClient.js';

/** Scalar fields that exist on production even before credential migrations */
const DOCTOR_BASE_SELECT = {
  id: true,
  name: true,
  createdAt: true,
  availableHours: true,
  bio: true,
  picture: true,
  fee: true,
  rating: true,
  specialty: true,
  isOnline: true,
  userId: true,
  workDays: true,
};

const DOCTOR_SELECT_WITH_VERIFICATION = {
  ...DOCTOR_BASE_SELECT,
  verificationStatus: true,
};

export const requireDoctorProfile = async (req, res, next) => {
  try {
    let doctor;
    try {
      doctor = await prisma.doctor.findUnique({
        where: { userId: req.user.id },
        select: DOCTOR_SELECT_WITH_VERIFICATION,
      });
    } catch (err) {
      // P2022: verificationStatus (or other new columns) missing in DB
      if (err.code === 'P2022' || /verificationStatus|ColumnNotFound/i.test(err.message || '')) {
        doctor = await prisma.doctor.findUnique({
          where: { userId: req.user.id },
          select: DOCTOR_BASE_SELECT,
        });
        if (doctor) doctor.verificationStatus = 'UNVERIFIED';
      } else {
        throw err;
      }
    }

    if (!doctor) {
      return res.status(404).json({
        error:
          'No doctor profile is linked to this account. Contact an admin to finish onboarding.',
      });
    }

    if (!doctor.verificationStatus) {
      doctor.verificationStatus = 'UNVERIFIED';
    }

    req.doctor = doctor;
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: 'Failed to resolve doctor profile',
      detail: err.message,
    });
  }
};
