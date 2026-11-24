export const testnetDeployment = Object.freeze({
  factory: 'CAXF34REOUZ6JTF7M2XQEVCDO2B4ERRFIHLCTMWU6GXXWFY32LTSZLWP',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  receiptBase: 'https://horizon-testnet.stellar.org/transactions/',
  // IDs 0–2 were created during the factory and browser verification runs.
  firstPublicBasketId: 3,
  assets: Object.freeze([
    'CBWEBONGNAJCJSA3PVSYLHDJAZ7FVA73DMXQGZ73GSCTKBLXAXDBB4T7',
    'CDAFNWSSPHFC25P3YWC4NN4IS5D5NLZB2NUBTFLVJCTRDTSCNVNDQIHH',
  ]),
});
