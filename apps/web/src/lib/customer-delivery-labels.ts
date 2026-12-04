export const customerDeliveryLabels: Record<string,string> = {
  QUEUED:"等待提交企微", SENDING:"正在提交企微", WAITING_MEMBER:"待成员在企微确认", SENT:"企微已发送",
  FAILED:"发送失败", BLOCKED:"投递已停止", UNKNOWN:"发送结果待核实", VERIFY_STOP_RECEIPT:"停止已受理，待确认该客户发送结果",
};

export function customerDeliveryLabel(state: unknown,stopState?: unknown) {
  if (state==="WAITING_MEMBER" && stopState==="ACCEPTED") return customerDeliveryLabels.VERIFY_STOP_RECEIPT;
  return customerDeliveryLabels[String(state)] ?? "等待投递状态";
}

export const customerStopLabels: Record<string,string> = {
  REQUESTED:"等待向企微提交整组停止申请", SENDING:"正在向企微申请停止整组群发", ACCEPTED:"企微已受理整组停止，以逐客发送回执为准",
  REJECTED:"企微拒绝停止申请", UNKNOWN:"停止结果待核实",
};
