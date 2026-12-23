"use client";

import { useState } from "react";
import { Button, Dialog, QuantityStepper } from "../../components/ui";

export function DialogDemo() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Open dialog
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Our policies were updated"
        description="Please read the latest Legal and Policies collection and accept it again before placing your order."
        footer={
          <>
            <Button variant="link" onClick={() => setOpen(false)}>
              Back to cart
            </Button>
            <Button onClick={() => setOpen(false)}>Review policies</Button>
          </>
        }
      />
    </>
  );
}

export function StepperDemo() {
  return (
    <div className="flex flex-wrap items-center gap-6">
      <QuantityStepper defaultValue={1} max={5} />
      <QuantityStepper defaultValue={5} max={5} label="Quantity at limit" />
    </div>
  );
}
