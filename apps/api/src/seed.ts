import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { log, one, pool, tx } from './db.js';
import { saveDoc } from './modules/assistant.js';
import { PLACES } from './modules/integrations.js';

export const DEMO_PASSWORD = 'Demo@1234';
const DOCS = [
  { title: 'Delivery rules', roles: ['dispatcher', 'driver', 'warehouse', 'customer', 'admin'], body: 'Every delivery needs proof: the name of the person who took the parcel and their signature.\n\nIf nobody is home, the driver reports a failed delivery and the parcel goes back to the warehouse. We try again on the next trip.' },
  { title: 'Cancelling a shipment', roles: ['dispatcher', 'customer', 'warehouse', 'admin'], body: 'A customer can cancel a shipment before it is assigned to a trip. After the driver has left, a shipment cannot be cancelled.' },
  { title: 'Driver safety', roles: ['driver', 'dispatcher', 'admin'], body: 'Drivers must take a 15 minute break after 4 hours of driving. Report a vehicle breakdown to the dispatcher at once and do not move the parcels to another vehicle without permission.' },
  { title: 'Vehicle maintenance policy', roles: ['admin', 'dispatcher'], body: 'Each vehicle needs an oil change every 5000 km and a brake check every 3 months. A vehicle in the workshop cannot be used for trips.' },
] as const;

/** Adds sample people, vehicles and shipments. Does nothing if data is already there. */
export async function seed() {
  if (await one('SELECT 1 FROM users LIMIT 1')) return;
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  await tx(async (db) => {
    const user = async (email: string, name: string, role: string) =>
      (await one('INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING id', [`${email}@demo.test`, name, hash, role], db))!.id as string;
    await user('dispatcher', 'Meera Joshi', 'dispatcher');
    await user('warehouse', 'Imran Shaikh', 'warehouse');
    await user('admin', 'Kavita Rao', 'admin');
    const customers = [await user('customer', 'Anita Stores', 'customer'), await user('customer2', 'Green Leaf Pharmacy', 'customer')];
    for (const [i, [email, name]] of ([['driver', 'Ravi Kumar'], ['driver2', 'Suresh Patil'], ['driver3', 'Deepa Nair']] as const).entries()) {
      await db.query('INSERT INTO drivers (user_id, licence_no, phone) VALUES ($1,$2,$3)', [await user(email, name, 'driver'), `KA-DEMO-000${i + 1}`, `+91 90000 0000${i + 1}`]);
    }
    const central = (await one(`INSERT INTO warehouses (name, lat, lng) VALUES ('Central Warehouse', 12.9716, 77.5946) RETURNING id`, [], db))!.id;
    await db.query(`INSERT INTO warehouses (name, lat, lng) VALUES ('North Warehouse', 13.0285, 77.5409)`);
    await db.query(`INSERT INTO vehicles (plate, type, capacity_kg) VALUES ('KA 01 AB 1234','van',500), ('KA 02 CD 5678','truck',2000), ('KA 03 EF 9012','bike',30)`);
    await db.query(`INSERT INTO maintenance (vehicle_id, title, due_on) SELECT id, 'Oil change', current_date + 5 FROM vehicles WHERE type = 'truck'`);

    const people = ['Asha Menon', 'Vikram Shetty', 'Neha Gupta', 'Farhan Ali', 'Lakshmi Iyer', 'Rohan Das', 'Pooja Hegde', 'Arjun Reddy'];
    const spots = [1, 2, 3, 6, 8, 0, 9, 13]; // positions in PLACES
    for (const [i, name] of people.entries()) {
      const [area, lat, lng] = PLACES[spots[i]!]!;
      const s = await one(
        `INSERT INTO shipments (customer_id, warehouse_id, receiver_name, address, lat, lng, weight_kg, window_start, window_end, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7, now(), now() + $8 * interval '1 hour', $9) RETURNING id`,
        [customers[i % 2], central, name, `${12 + i * 7}, 2nd Cross, ${area}, Bangalore`, lat, lng, 3 + i * 4, 6 + i, i < 6 ? 'received' : 'created'], db,
      );
      await db.query(`INSERT INTO status_events (shipment_id, from_status, to_status) VALUES ($1, NULL, 'created')`, [s!.id]);
      if (i < 6) await db.query(`INSERT INTO status_events (shipment_id, from_status, to_status) VALUES ($1, 'created', 'received')`, [s!.id]);
    }
  });
  for (const d of DOCS) await saveDoc({ ...d, roles: [...d.roles] });
  log({ msg: 'demo data added' });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) { await seed(); await pool.end(); }
