export const testnetDeployment = Object.freeze({
  factory: 'CAXF34REOUZ6JTF7M2XQEVCDO2B4ERRFIHLCTMWU6GXXWFY32LTSZLWP',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  receiptBase: 'https://horizon-testnet.stellar.org/transactions/',
  // IDs 0–2 were created during the factory and browser verification runs.
  firstPublicBasketId: 3,
  assetIssuer: 'GBXWC72SK3MAZUE2M2PLYG2ZJU4UIIQJ2HPNI72IYC7LYBWU73E7TWNF',
  assets: Object.freeze({
    CAIRNA: 'CBWEBONGNAJCJSA3PVSYLHDJAZ7FVA73DMXQGZ73GSCTKBLXAXDBB4T7',
    CAIRNB: 'CDAFNWSSPHFC25P3YWC4NN4IS5D5NLZB2NUBTFLVJCTRDTSCNVNDQIHH',
  }),
});
