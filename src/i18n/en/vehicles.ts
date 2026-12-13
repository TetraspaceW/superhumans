import type { VehicleModel } from '../../core/vehicles';

/** What each vehicle is called, what the battle log calls it ("the car"), and what the garage says about it. */
export const vehicles: Record<VehicleModel, { name: string; noun: string; desc: string }> = {
  car: { name: 'Car', noun: 'car', desc: 'An ordinary and inconspicuous four-seater.' },
  motorbike: { name: 'Motorbike', noun: 'motorbike', desc: 'Faster than a car, but the rider is exposed.' },
  interceptor: { name: 'Interceptor', noun: 'interceptor', desc: 'An armoured persuit vehicle, fast with bulletproof windows.' },
  'armoured-car': { name: 'Armoured car', noun: 'armoured car', desc: 'A truck for carrying cash and valuables; slow, heavy, and adapted to the number of bank robberies in the city.' },
  helicopter: { name: 'Helicopter', noun: 'helicopter', desc: 'Fast and loud.' },
  vtol: { name: 'VTOL jet', noun: 'jet', desc: 'Tinker-designed jump jet; just about the best vehicle that can be manufactured en-masse.' },
};
