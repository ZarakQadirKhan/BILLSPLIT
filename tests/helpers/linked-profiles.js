// Represent phones already verified in fixtures for features unrelated to onboarding.
export async function linkTestProfiles(db,...userIds) {
  for(const userId of userIds)await db.insert('wa_links',{
    id:'test-phone-'+userId,userId,binding:'fixture-'+userId,last4:'0101',remindersAllowed:false
  });
}
