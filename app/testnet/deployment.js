const cairnIssuer = 'GBXWC72SK3MAZUE2M2PLYG2ZJU4UIIQJ2HPNI72IYC7LYBWU73E7TWNF';
const circleFaucet = Object.freeze({ url: 'https://faucet.circle.com/', label: 'Circle faucet' });

export const testnetDeployment = Object.freeze({
  factory: 'CAXF34REOUZ6JTF7M2XQEVCDO2B4ERRFIHLCTMWU6GXXWFY32LTSZLWP',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  receiptBase: 'https://horizon-testnet.stellar.org/transactions/',
  explorerBase: 'https://stellar.expert/explorer/testnet/',
  passkey: Object.freeze({
    accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
    webauthnVerifierAddress: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  }),
  // IDs 0–2 were created during the factory and browser verification runs.
  firstPublicBasketId: 3,
  assets: Object.freeze({
    XLM: Object.freeze({
      contract: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      funding: Object.freeze({ url: 'https://lab.stellar.org/account/fund?network=testnet', label: 'Stellar Lab faucet' }),
    }),
    USDC: Object.freeze({
      issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      contract: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
      funding: circleFaucet,
    }),
    EURC: Object.freeze({
      issuer: 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO',
      contract: 'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ',
      funding: circleFaucet,
    }),
    PYUSD: Object.freeze({
      issuer: 'GBT2KJDKUZYZTQPCSR57VZT5NJHI4H7FOB5LT5FPRWSR7I5B4FS3UU7G',
      contract: 'CACZL3MGXXP3O6ROMB4Q36ROFULRWD6QARPE3AKWPSWMYZVF2474CBXP',
      funding: Object.freeze({ url: 'https://faucet.paxos.com/', label: 'Paxos faucet' }),
    }),
    CAIRNA: Object.freeze({
      issuer: cairnIssuer,
      contract: 'CBWEBONGNAJCJSA3PVSYLHDJAZ7FVA73DMXQGZ73GSCTKBLXAXDBB4T7',
    }),
    CAIRNB: Object.freeze({
      issuer: cairnIssuer,
      contract: 'CDAFNWSSPHFC25P3YWC4NN4IS5D5NLZB2NUBTFLVJCTRDTSCNVNDQIHH',
    }),
  }),
});
