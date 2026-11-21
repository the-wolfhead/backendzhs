/**
 * Notify payment gateway to credit doctor's wallet after appointment completion.
 */
const PAYMENT_API_URL = (
  process.env.PAYMENT_API_URL ||
  process.env.PAYMENT_BACKEND_URL ||
  'https://paymentgatewaybackend-580i.onrender.com'
).replace(/\/$/, '');

export async function creditDoctorEarningOnCompletion(appointment) {
  const meta =
    appointment.metadata && typeof appointment.metadata === 'object'
      ? appointment.metadata
      : {};

  if (meta.doctorEarningCredited === true) {
    return { skipped: true, reason: 'already_credited' };
  }

  const doctor = appointment.Doctor;
  const doctorUserId = doctor?.userId || appointment.doctorUserId;
  if (!doctorUserId) {
    console.warn(
      `[doctor-earning] Appointment ${appointment.id}: doctor has no linked userId — skip credit`
    );
    return { skipped: true, reason: 'no_doctor_user' };
  }

  // Prefer paid amount; fall back to doctor fee
  let gross =
    appointment.amount != null
      ? Number(appointment.amount)
      : doctor?.fee != null
        ? Number(doctor.fee)
        : null;

  if (!gross || gross <= 0) {
    console.warn(
      `[doctor-earning] Appointment ${appointment.id}: no positive amount/fee — skip credit`
    );
    return { skipped: true, reason: 'no_amount' };
  }

  // Only credit when payment succeeded (or free/direct if you allow)
  const payStatus = String(appointment.paymentStatus || '').toUpperCase();
  if (payStatus && payStatus !== 'SUCCESS' && payStatus !== 'PAID' && payStatus !== 'COMPLETED') {
    // Allow DIRECT unpaid only if amount is 0 — otherwise require SUCCESS
    if (payStatus === 'PENDING' || payStatus === 'FAILED') {
      console.warn(
        `[doctor-earning] Appointment ${appointment.id}: paymentStatus=${payStatus} — skip credit`
      );
      return { skipped: true, reason: 'payment_not_success', paymentStatus: payStatus };
    }
  }

  const key = process.env.INTERNAL_API_KEY || process.env.PAYMENT_INTERNAL_API_KEY;
  if (!key) {
    console.error('[doctor-earning] INTERNAL_API_KEY not set on ZHS backend');
    return { skipped: true, reason: 'no_internal_key' };
  }

  const url = `${PAYMENT_API_URL}/api/internal/doctor-earning`;
  const body = {
    doctorUserId,
    appointmentId: appointment.id,
    grossAmount: gross,
    doctorName: doctor?.name || doctor?.User?.name,
    doctorEmail: doctor?.User?.email,
    paymentReference: appointment.paymentReference || null,
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-api-key': key,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error('[doctor-earning] payment API error', res.status, data);
      return { skipped: false, success: false, status: res.status, data };
    }
    return { skipped: false, success: true, data };
  } catch (err) {
    console.error('[doctor-earning] request failed', err.message);
    return { skipped: false, success: false, error: err.message };
  }
}
