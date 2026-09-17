import express from 'express';
import prisma from '../prismaClient.js';
import { asyncHandler } from '../utils/asyncHandler.js'
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireRole } from '../middleware/roleMiddleware.js';


const router = express.Router();

/* ================================
   📍 Get all doctors (search)
================================== */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { q } = req.query

    // Only verified doctors appear in patient-facing lists
    const verifiedFilter = { verificationStatus: 'VERIFIED' }
    const searchFilter = q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { specialty: { has: q } },
          ],
        }
      : {}

    let doctors
    try {
      doctors = await prisma.doctor.findMany({
        where: { ...verifiedFilter, ...searchFilter },
        orderBy: { createdAt: 'desc' },
      })
    } catch (e) {
      // Column missing: fall back without verification filter (legacy DB)
      if (e.code === 'P2022' || /verificationStatus/i.test(e.message || '')) {
        doctors = await prisma.doctor.findMany({
          where: Object.keys(searchFilter).length ? searchFilter : undefined,
          orderBy: { createdAt: 'desc' },
        })
      } else {
        throw e
      }
    }

    res.json({
      success: true,
      data: doctors,
    })
  })
)

/* ================================
   📍 Get doctor by ID
================================== */
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id)

    if (isNaN(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid doctor ID',
      })
    }

    let doctor
    try {
      doctor = await prisma.doctor.findUnique({ where: { id } })
    } catch (e) {
      doctor = await prisma.doctor.findUnique({ where: { id } })
    }

    if (!doctor) {
      return res.status(404).json({
        success: false,
        message: 'Doctor not found',
      })
    }

    // Hide unverified doctors from public patient API
    if (doctor.verificationStatus && doctor.verificationStatus !== 'VERIFIED') {
      return res.status(404).json({
        success: false,
        message: 'Doctor not found',
      })
    }

    res.json({
      success: true,
      data: doctor,
    })
  })
)

/* ================================
   ➕ Create doctor
================================== */
router.post(
  '/',
  authenticateToken,
  requireRole('SUPER_ADMIN'),
  asyncHandler(async (req, res) => {
    const {
      name,
      specialty,
      bio,
      rating,
      availableHours,
    } = req.body

    // ✅ Basic validation
    if (!name || !specialty) {
      return res.status(400).json({
        success: false,
        message: 'Name and specialty are required',
      })
    }

    // ✅ Ensure specialty is array
    const parsedSpecialty =
      Array.isArray(specialty) ? specialty : [specialty]

    // ✅ Safe JSON parsing
    let parsedHours = null
    if (availableHours) {
      try {
        parsedHours =
          typeof availableHours === 'string'
            ? JSON.parse(availableHours)
            : availableHours
      } catch {
        return res.status(400).json({
          success: false,
          message: 'Invalid availableHours JSON',
        })
      }
    }

    const doctor = await prisma.doctor.create({
      data: {
        name,
        specialty: parsedSpecialty,
        bio: bio || null,
        rating: rating ?? 0,
        availableHours: parsedHours,
      },
    })

    res.status(201).json({
      success: true,
      data: doctor,
    })
  })
)

export default router
