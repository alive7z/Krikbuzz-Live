// Creates or promotes the admin account from ADMIN_EMAIL and ADMIN_PASSWORD.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { loadConfig } from '../config.js';
import { User } from '../models/User.js';

const BCRYPT_ROUNDS = 10;

export async function seedAdmin({ adminEmail, adminPassword, adminName = 'Admin' } = {}) {
  const email = String(adminEmail || '').trim().toLowerCase();
  const password = String(adminPassword || '');

  if (!email || !password) {
    throw new Error(
      'Missing ADMIN_EMAIL or ADMIN_PASSWORD. Set both in .env before running seed:admin.'
    );
  }

  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role !== 'admin') {
      existing.role = 'admin';
      await existing.save();
      return { created: false, promoted: true, user: existing.toPublicUser() };
    }
    return { created: false, promoted: false, user: existing.toPublicUser() };
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const user = await User.create({
    email,
    passwordHash,
    name: adminName,
    role: 'admin',
  });

  return { created: true, promoted: false, user: user.toPublicUser() };
}

async function runCli() {
  const config = loadConfig();

  if (!config.adminEmail || !config.adminPassword) {
    throw new Error(
      'Missing ADMIN_EMAIL or ADMIN_PASSWORD. Set both in .env before running seed:admin.'
    );
  }

  await mongoose.connect(config.mongodbUri);

  try {
    const result = await seedAdmin({
      adminEmail: config.adminEmail,
      adminPassword: config.adminPassword,
    });

    if (result.created) {
      console.log(`Admin user created: ${result.user.email}`);
    } else if (result.promoted) {
      console.log(`Existing user promoted to admin: ${result.user.email}`);
    } else {
      console.log(`Admin user already exists: ${result.user.email}`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runCli().catch((err) => {
    console.error(`seed:admin failed: ${err.message}`);
    process.exit(1);
  });
}
