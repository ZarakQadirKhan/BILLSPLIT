export const proposal=(overrides={})=>({title:null,items:[],tax:null,discount:null,deliveryCents:null,serviceCents:null,
  tipCents:null,receiptTotalCents:null,nonDiners:[],payers:null,questions:[],...overrides});
export const row=(overrides={})=>({target:null,name:'Fries',quantity:1,priceCents:45000,priceBasis:'line',eligible:null,servings:null,question:null,...overrides});
