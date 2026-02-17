// Quick script to update a lead to no_answer state for testing
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  // Find a lead with email
  const lead = await prisma.lead.findFirst({
    where: { email: { not: null } },
    orderBy: { createdAt: 'desc' }
  });
  
  if (!lead) {
    console.log('No lead with email found');
    return;
  }
  
  console.log('Found lead:', lead.name, lead.email);
  
  // Update to no_answer state
  const updated = await prisma.lead.update({
    where: { id: lead.id },
    data: { state: 'no_answer' }
  });
  
  console.log('Updated lead to no_answer:', updated.name, updated.state);
  
  // Verify the email fields exist
  console.log('Email fields:');
  console.log('  email:', updated.email);
  console.log('  emailSent:', updated.emailSent);
  console.log('  emailState:', updated.emailState);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
