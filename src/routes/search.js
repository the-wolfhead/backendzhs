import express from 'express';
import prisma from '../prismaClient.js';

const router = express.Router();

// 🔍 Search or list all
router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim().toLocaleLowerCase();

  try {
    const [doctors, hospitals, labs, pharmacies] = await Promise.all([
      prisma.doctor.findMany({ where: { verificationStatus: 'VERIFIED' } }).catch(async (e) => {
        if (e.code === 'P2022') return prisma.doctor.findMany();
        throw e;
      }),
      prisma.hospital.findMany(),
      prisma.lab.findMany(),
      prisma.pharmacy.findMany(),
    ]);

    const matches = (record, fields) => {
      if (!q) return true;
      return fields.some((field) => {
        const value = record?.[field];
        return (Array.isArray(value) ? value : [value])
          .some((part) => part != null && String(part).toLocaleLowerCase().includes(q));
      });
    };

    const filteredDoctors = doctors.filter((doctor) => matches(doctor, ['name', 'specialty', 'bio']));
    const filteredHospitals = hospitals.filter((hospital) => matches(hospital, ['name', 'address', 'specialty', 'phone']));
    const filteredLabs = labs.filter((lab) => matches(lab, ['name', 'services', 'address', 'phone']));
    const filteredPharmacies = pharmacies.filter((pharmacy) => matches(pharmacy, ['name', 'address', 'phone']));

    res.json({
      doctors: filteredDoctors,
      hospitals: filteredHospitals,
      labs: filteredLabs,
      pharmacies: filteredPharmacies,
    });
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ message: 'Server error', error });
  }
});

export default router;
