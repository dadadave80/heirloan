import { expect, test } from "bun:test";
import { encodeAbiParameters, getAddress, keccak256, stringToHex, zeroAddress } from "viem";
import { deploymentFromBroadcast } from "./generate-bindings";

const diamond = "0x00000000000000000000000000000000000000aa";
const admin = "0x00000000000000000000000000000000000000bb";
const factory = "0xb4706aaf35d64cc2ab9e67daac1cad94101280a2";
const hash = keccak256(stringToHex("fixture"));
const selector = "0x12345678";
const topic = (s:string) => keccak256(stringToHex(s));
const addrTopic = (a:string) => "0x"+a.slice(2).padStart(64,"0");
function fixture() {
  const creation = {
    address:factory, removed:false, transactionHash:hash,
    topics:[topic("DiamondDeployed(address,address,bytes32,bytes32,address)"),addrTopic(diamond),addrTopic(admin),hash],
    data:topic("Heirloan product v1")+addrTopic(admin).slice(2)
  };
  const cut = {
    address:diamond, removed:false, transactionHash:hash, topics:[topic("DiamondCut((address,uint8,bytes4[])[],address,bytes)")],
    data:encodeAbiParameters([{type:"tuple[]",components:[{type:"address"},{type:"uint8"},{type:"bytes4[]"}]},{type:"address"},{type:"bytes"}],
      [[[admin,0,[selector]]],zeroAddress,"0x"])
  };
  return {chain:296,pending:[],returns:{diamond_:{value:diamond}},transactions:[{hash,function:"deployStrict(...)"}],
    receipts:[{status:"0x1",transactionHash:hash,blockNumber:"0xf0",from:admin,to:factory,logs:[creation,cut]}]};
}
test("records only the product receipt with complete selector coverage", () => {
  const run=fixture();
  expect(deploymentFromBroadcast(run,new Set([selector]))).toEqual({chainId:296,diamond:getAddress(diamond),transactionHash:hash,blockNumber:"240"});
  expect(()=>deploymentFromBroadcast(run,new Set(["0x11111111"]))).toThrow("selectors");
  run.receipts[0]!.logs[0]!.removed=true;
  expect(()=>deploymentFromBroadcast(run,new Set([selector]))).toThrow("creation");
});
test("rejects fork output without successful live receipts", () => {
  const run=fixture();
  run.receipts[0]!.status="0x0";
  expect(()=>deploymentFromBroadcast(run,new Set([selector]))).toThrow("successful");
  run.chain=295;
  expect(()=>deploymentFromBroadcast(run,new Set([selector]))).toThrow("testnet");
});
