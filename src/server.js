import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import authRoutes from './routes/authRoutes.js';
import providerSignupRoutes from './routes/providerSignup.routes.js';
import patientRecordRoutes from './routes/patientRecord.routes.js';
import userRoutes from './routes/userRoutes.js';
import doctorRoutes from './routes/doctorRoutes.js';
import hospitalRoutes from './routes/hospitalRoutes.js'
import labRoutes from './routes/labRoutes.js'
import pharmacyRoutes from './routes/pharmacyRoutes.js'
import appointmentRoutes from './routes/appointmentRoutes.js';
import searchRoutes from './routes/search.js';
import walletRoutes from './routes/wallet.routes.js';
import detailsRoutes from './routes/details.js';
import paymentRoutes from './routes/payment.js';
import adminDashboardRoutes from './routes/admin.dashboard.routes.js';
import doctorPortalRoutes from './routes/doctorPortal.routes.js';
import dependentRoutes from './routes/dependentRoutes.js';
import uploadRoutes from './routes/uploadRoutes.js';
import {errorHandler} from './middleware/error.middleware.js';
import { verifySmtpConnection } from './utils/email.js';


dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

app.use('/api/auth/signup', providerSignupRoutes);
app.use('/auth', authRoutes);
app.use('/auth/signup', providerSignupRoutes);
app.use('/user', userRoutes);
app.use('/patient-records', patientRecordRoutes);
app.use('/doctors', doctorRoutes);
app.use('/hospitals', hospitalRoutes)
app.use('/labs', labRoutes)
app.use('/pharmacies', pharmacyRoutes)
app.use('/appointments', appointmentRoutes);
app.use('/search', searchRoutes);
app.use('/wallet', walletRoutes);
app.use('/details', detailsRoutes);
app.use('/payment', paymentRoutes);
app.use('/admin/dashboard', adminDashboardRoutes);
app.use('/doctor', doctorPortalRoutes);
app.use('/dependents', dependentRoutes);
app.use('/uploads', uploadRoutes);
app.use(errorHandler)

app.get('/', (req, res) => res.send('Backend running 🚀'));



const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`✅ Server running on port ${PORT}`);
  verifySmtpConnection().catch(() => {});
});
