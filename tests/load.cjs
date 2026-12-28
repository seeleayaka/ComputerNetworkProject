// Load the same dependency-free scripts used by the offline browser.
for (const name of ['wire','ppp','ipv4','kernel','lan','rip','lab','session']) require('../src/'+name+'.js');
module.exports=globalThis.Campus;
