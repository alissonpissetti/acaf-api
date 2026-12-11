import { MOVLY_GOOGLE_PRIVATE_KEYS } from './calendar.constants';
import { movlyAppointmentIdFromEvent } from './google-calendar-api.client';

describe('Google import anti-loop', () => {
  it('reads movlyAppointmentId from extended properties', () => {
    const id = 'apt-123';
    const ev = {
      extendedProperties: {
        private: { [MOVLY_GOOGLE_PRIVATE_KEYS.appointmentId]: id },
      },
    };
    expect(movlyAppointmentIdFromEvent(ev)).toBe(id);
  });

  it('returns null when tag is absent', () => {
    expect(movlyAppointmentIdFromEvent({ summary: 'Personal' })).toBeNull();
  });
});