require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function testAPI() {
  console.log('\n--- STARTING BACKEND API VERIFICATION TESTS ---');
  const baseUrl = 'http://localhost:3000';
  const email = `tester_${Date.now()}@example.com`;
  const password = 'TestPassword123';
  const newPassword = 'NewTestPassword456!';
  let token = '';
  let userId = null;
  let streamToken = '';
  let publishUrl = '';

  try {
    // 1. Health check
    console.log('1. Checking health check endpoint...');
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthData = await healthRes.json();
    console.log(`   Health check status: ${healthRes.status} Payload:`, healthData);

    if (healthRes.status !== 200) throw new Error('Health check failed');

    // 2. Signup
    console.log('\n2. Registering new user...');
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const signupData = await signupRes.json();
    console.log(`   Signup status: ${signupRes.status}`);
    if (signupRes.status !== 201) throw new Error(`Signup failed: ${signupData.error}`);
    console.log(`   User created: ${signupData.user.email}`);

    // 3. Login
    console.log('\n3. Logging in...');
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const loginData = await loginRes.json();
    console.log(`   Login status: ${loginRes.status}`);
    if (loginRes.status !== 200) throw new Error(`Login failed: ${loginData.error}`);
    token = loginData.token;
    userId = loginData.user.id;
    console.log(`   JWT Token acquired successfully`);

    // 4. Profile check (should be free)
    console.log('\n4. Checking user profile (Initial state)...');
    const profileRes = await fetch(`${baseUrl}/api/auth/profile`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const profileData = await profileRes.json();
    console.log(`   Profile check: ${profileRes.status} isPremium: ${profileData.user.isPremium}`);
    if (profileData.user.isPremium) throw new Error('User should not be premium initially');

    // 5. Go Live (should fail on free account when requesting both platforms)
    console.log('\n5. Testing "Go Live" handshake on Free account requesting BOTH platforms (should be blocked)...');
    const goLiveFreeBothRes = await fetch(`${baseUrl}/api/streams/go-live`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}` 
      },
      body: JSON.stringify({ platforms: ['youtube', 'facebook'] })
    });
    const goLiveFreeBothData = await goLiveFreeBothRes.json();
    console.log(`   Go Live (Free multi-stream check) status: ${goLiveFreeBothRes.status} (Expected: 403), Error: ${goLiveFreeBothData.error}`);
    if (goLiveFreeBothRes.status !== 403) throw new Error('Go Live multi-streaming was not blocked on Free account');

    // 6. Go Live (should succeed on free account when requesting exactly 1 platform)
    console.log('\n6. Testing "Go Live" handshake on Free account requesting ONE platform (should succeed)...');
    const goLiveFreeSingleRes = await fetch(`${baseUrl}/api/streams/go-live`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}` 
      },
      body: JSON.stringify({ platforms: ['youtube'] })
    });
    const goLiveFreeSingleData = await goLiveFreeSingleRes.json();
    console.log(`   Go Live (Free single-stream check) status: ${goLiveFreeSingleRes.status} (Expected: 200)`);
    if (goLiveFreeSingleRes.status !== 200) throw new Error(`Go Live single-streaming failed: ${goLiveFreeSingleData.error}`);

    // Stop the active stream before proceeding
    const stopRes = await fetch(`${baseUrl}/api/streams/stop`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    console.log(`   Stopped active stream. status: ${stopRes.status}`);

    // 7. Password reset flow
    console.log('\n7. Testing Password Reset flow...');
    console.log(`   Requesting verification code for email: ${email}`);
    const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    const forgotData = await forgotRes.json();
    console.log(`   Forgot password status: ${forgotRes.status} (Expected: 200)`);
    if (forgotRes.status !== 200) throw new Error(`Forgot password request failed: ${forgotData.error}`);

    // Retrieve code from Database directly since we are testing backend locally
    console.log('   Querying database for reset code...');
    const resetRecord = await prisma.passwordResetCode.findFirst({
      where: { email }
    });
    if (!resetRecord) throw new Error('Password reset code was not found in database');
    const resetCode = resetRecord.code;
    console.log(`   Retrieved code from database: ${resetCode}`);

    // Perform reset password
    console.log('   Submitting new password reset...');
    const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: resetCode, newPassword })
    });
    const resetData = await resetRes.json();
    console.log(`   Reset password status: ${resetRes.status} (Expected: 200)`);
    if (resetRes.status !== 200) throw new Error(`Password reset failed: ${resetData.error}`);

    // Verify old login fails
    console.log('   Verifying old password login fails...');
    const loginOldRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    console.log(`   Old login status: ${loginOldRes.status} (Expected: 401)`);
    if (loginOldRes.status === 200) throw new Error('Login with old password succeeded but should have failed');

    // Verify new login succeeds
    console.log('   Verifying new password login succeeds...');
    const loginNewRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: newPassword })
    });
    const loginNewData = await loginNewRes.json();
    console.log(`   New login status: ${loginNewRes.status} (Expected: 200)`);
    if (loginNewRes.status !== 200) throw new Error(`Login with new password failed: ${loginNewData.error}`);
    token = loginNewData.token; // Update token

    // 8. Admin portal actions
    console.log('\n8. Testing Admin Portal API Controls...');
    console.log('   Logging in as administrator...');
    const adminLoginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.ADMIN_PASSWORD || 'admin_secure_password_2026' })
    });
    const adminLoginData = await adminLoginRes.json();
    console.log(`   Admin login status: ${adminLoginRes.status} (Expected: 200)`);
    if (adminLoginRes.status !== 200) throw new Error(`Admin login failed: ${adminLoginData.error}`);
    const adminToken = adminLoginData.token;

    // Get all users
    console.log('   Fetching user list via admin panel...');
    const adminUsersRes = await fetch(`${baseUrl}/api/admin/users`, {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    const adminUsersData = await adminUsersRes.json();
    console.log(`   Fetch users status: ${adminUsersRes.status} (Expected: 200)`);
    if (adminUsersRes.status !== 200) throw new Error(`Fetch users failed: ${adminUsersData.error}`);
    console.log(`   Total users in system: ${adminUsersData.users.length}`);
    const foundUser = adminUsersData.users.find(u => u.id === userId);
    if (!foundUser) throw new Error('Tester user was not found in admin user list');

    // Provision premium duration
    console.log(`   Provisioning 30 days premium duration for tester user (ID: ${userId})...`);
    const adminUpgradeRes = await fetch(`${baseUrl}/api/admin/users/${userId}/premium`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${adminToken}`
      },
      body: JSON.stringify({ isPremium: true, durationDays: 30 })
    });
    const adminUpgradeData = await adminUpgradeRes.json();
    console.log(`   Admin upgrade user status: ${adminUpgradeRes.status} (Expected: 200)`);
    if (adminUpgradeRes.status !== 200) throw new Error(`Admin user upgrade failed: ${adminUpgradeData.error}`);
    console.log(`   User premium status updated: isPremium: ${adminUpgradeData.user.isPremium}, validity: ${adminUpgradeData.user.premiumUntil}`);

    // 9. Profile check after admin upgrade (should be premium)
    console.log('\n9. Checking user profile again after admin upgrade...');
    const profilePremRes = await fetch(`${baseUrl}/api/auth/profile`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const profilePremData = await profilePremRes.json();
    console.log(`   Profile check: ${profilePremRes.status} isPremium: ${profilePremData.user.isPremium} PremiumUntil: ${profilePremData.user.premiumUntil}`);
    if (!profilePremData.user.isPremium) throw new Error('User is not premium after admin upgrade');

    // 10. Go Live on premium account requesting BOTH platforms (should succeed)
    console.log('\n10. Testing "Go Live" handshake on Premium account requesting BOTH platforms...');
    const goLivePremRes = await fetch(`${baseUrl}/api/streams/go-live`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}` 
      },
      body: JSON.stringify({ platforms: ['youtube', 'facebook'] })
    });
    const goLivePremData = await goLivePremRes.json();
    console.log(`   Go Live (Premium multi-stream check) status: ${goLivePremRes.status} (Expected: 200)`);
    if (goLivePremRes.status !== 200) throw new Error(`Go Live failed: ${goLivePremData.error}`);
    publishUrl = goLivePremData.publishUrl;
    streamToken = goLivePremData.streamToken;
    console.log(`   Publish URL: ${publishUrl}`);
    console.log(`   Stream Key Token: ${streamToken}`);

    // 11. Auth Webhook validation endpoint
    console.log('\n11. Testing internal RTMP Auth webhook validation...');
    const validateRes = await fetch(`${baseUrl}/api/streams/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app: 'live',
        name: userId.toString(),
        token: streamToken
      })
    });
    const validateText = await validateRes.text();
    console.log(`   RTMP Auth webhook validation status: ${validateRes.status} Body: ${validateText}`);
    if (validateRes.status !== 200 || validateText !== 'OK') {
      throw new Error(`Auth webhook failed: ${validateText}`);
    }

    // Stop active stream at the end
    const stopEndRes = await fetch(`${baseUrl}/api/streams/stop`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    console.log(`   Stopped active stream at test end. status: ${stopEndRes.status}`);

    console.log('\n--- ALL API ROUTE TESTS PASSED SUCCESSFULLY! ---\n');

  } catch (error) {
    console.error('\n❌ Test failed with error:', error.message);
    await prisma.$disconnect();
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

testAPI();
