import type { VehicleModel } from '../../core/vehicles';

/** What each vehicle is called, what the battle log calls it ("the car"), and what the garage says about it. */
export const vehicles: Record<VehicleModel, { name: string; noun: string; desc: string }> = {
  car: { name: 'Car', noun: 'car', desc: 'An four-seater for inconspicuous travel through a city.' },
  motorbike: { name: 'Motorbike', noun: 'motorbike', desc: 'Faster than a car with an exposed rider and passenger.' },
  interceptor: { name: 'Interceptor', noun: 'interceptor', desc: 'An armoured persuit vehicle, fast with bulletproof windows.' },
  'armoured-car': { name: 'Armoured car', noun: 'armoured car', desc: 'A truck for carrying cash and valuables; slow, heavy, and adapted to the number of bank robberies in the city.' },
  helicopter: { name: 'Helicopter', noun: 'helicopter', desc: 'Fast and loud flight over the rooftops.' },
  vtol: { name: 'VTOL jet', noun: 'jet', desc: 'Tinker-designed jump jet with all the features relying on powers stripped out; just about the best thing that can be manufactured on an assembly line.' },
};
