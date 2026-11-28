// The pilot uses XLM and testnet USDC. Baskets support two to five approved assets.
export const testnetDeployment = Object.freeze({
  factory: 'CAQ3QRZL5K423OFSTCPPZPLBAHOTJSLSDXI2TOJXQBGUKTH4DLJDNF7W',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  receiptBase: 'https://stellar.expert/explorer/testnet/tx/',
  explorerBase: 'https://stellar.expert/explorer/testnet/',
  passkey: Object.freeze({
    accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
    webauthnVerifierAddress: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  }),
  firstPublicBasketId: 0,
  assets: Object.freeze({
    XLM: Object.freeze({
      contract: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      funding: Object.freeze({ url: 'https://lab.stellar.org/account/fund?network=testnet', label: 'Stellar Lab faucet' }),
    }),
    USDC: Object.freeze({
      issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      contract: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
      funding: Object.freeze({ url: 'https://faucet.circle.com/', label: 'Circle faucet' }),
    }),
  }),
});
